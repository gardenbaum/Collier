//! Preferences management commands.
//!
//! Handles loading and saving user preferences to disk.

use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager};

use crate::beads::types::{BdError, BdResult};
use crate::types::{validate_agent_notifications, validate_theme, AppPreferences};

/// Gets the path to the preferences file.
pub fn get_preferences_path(app: &AppHandle) -> Result<PathBuf, String> {
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to get app data directory: {e}"))?;

    // Ensure the directory exists
    std::fs::create_dir_all(&app_data_dir)
        .map_err(|e| format!("Failed to create app data directory: {e}"))?;

    Ok(app_data_dir.join("preferences.json"))
}

/// Inner load helper: reads `preferences.json` from `path` and
/// deserializes it. Returns `AppPreferences::default()` when the file
/// doesn't exist yet. Exposed for sibling modules (e.g. `recent_repos`)
/// that need the same load semantics without going through a Tauri
/// command.
pub fn load_preferences_inner(path: &Path) -> Result<AppPreferences, String> {
    if !path.exists() {
        return Ok(AppPreferences::default());
    }
    let contents = std::fs::read_to_string(path).map_err(|e| {
        log::error!("Failed to read preferences file: {e}");
        format!("Failed to read preferences file: {e}")
    })?;
    let mut prefs: AppPreferences = serde_json::from_str(&contents).map_err(|e| {
        log::error!("Failed to parse preferences JSON: {e}");
        format!("Failed to parse preferences: {e}")
    })?;
    // The UI shows the thresholds Rust has in force, never a zero.
    prefs.rules = prefs.rules.sanitized();
    Ok(prefs)
}

/// Inner save helper: serializes `prefs` and writes atomically (temp
/// file + rename) to `path`. Exposed for sibling modules that need to
/// persist without going through a Tauri command.
pub fn save_preferences_inner(path: &Path, prefs: &AppPreferences) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| {
            log::error!("Failed to create preferences directory: {e}");
            format!("Failed to create preferences directory: {e}")
        })?;
    }

    let json_content = serde_json::to_string_pretty(prefs).map_err(|e| {
        log::error!("Failed to serialize preferences: {e}");
        format!("Failed to serialize preferences: {e}")
    })?;

    let temp_path = path.with_extension("tmp");
    std::fs::write(&temp_path, json_content).map_err(|e| {
        log::error!("Failed to write preferences file: {e}");
        format!("Failed to write preferences file: {e}")
    })?;

    if let Err(rename_err) = std::fs::rename(&temp_path, path) {
        log::error!("Failed to finalize preferences file: {rename_err}");
        if let Err(remove_err) = std::fs::remove_file(&temp_path) {
            log::warn!("Failed to remove temp file after rename failure: {remove_err}");
        }
        return Err(format!("Failed to finalize preferences file: {rename_err}"));
    }
    Ok(())
}

/// Load preferences at startup, before the frontend exists. Any read
/// or parse failure is logged and yields the defaults so startup never
/// fails on a broken `preferences.json`.
pub fn load_startup_preferences(app: &AppHandle) -> AppPreferences {
    get_preferences_path(app)
        .and_then(|path| load_preferences_inner(&path))
        .inspect_err(|e| log::warn!("Failed to load preferences at startup: {e}"))
        .unwrap_or_default()
}

/// Loads user preferences from disk.
/// Returns default preferences if the file doesn't exist.
#[tauri::command]
pub async fn load_preferences(app: AppHandle) -> BdResult<AppPreferences> {
    log::debug!("Loading preferences from disk");
    let prefs_path = get_preferences_path(&app).map_err(|e| BdError::IoError { message: e })?;
    let preferences =
        load_preferences_inner(&prefs_path).map_err(|e| BdError::IoError { message: e })?;
    log::info!("Successfully loaded preferences");
    Ok(preferences)
}

/// Saves user preferences to disk.
/// Uses atomic write (temp file + rename) to prevent corruption.
#[tauri::command]
pub async fn save_preferences(app: AppHandle, mut preferences: AppPreferences) -> BdResult<()> {
    // Store, apply and send the same thresholds (a zero means the default).
    preferences.rules = preferences.rules.sanitized();
    validate_theme(&preferences.theme).map_err(|e| BdError::ParseError { message: e })?;
    validate_agent_notifications(preferences.agent_notifications.as_deref())
        .map_err(|e| BdError::ParseError { message: e })?;
    log::debug!("Saving preferences to disk: {preferences:?}");
    let prefs_path = get_preferences_path(&app).map_err(|e| BdError::IoError { message: e })?;
    save_preferences_inner(&prefs_path, &preferences)
        .map_err(|e| BdError::IoError { message: e })?;
    crate::beads::runner::set_bd_path_preference(preferences.bd_path.as_deref());
    crate::beads::rules::set(preferences.rules);
    log::info!("Successfully saved preferences to {prefs_path:?}");
    // Every window keeps a copy of the preferences; this keeps them in
    // step with what Rust now holds (Tempo-01 package 5).
    if let Err(e) = app.emit(PREFERENCES_CHANGED, &preferences) {
        log::warn!("preferences-changed not sent: {e}");
    }
    Ok(())
}

/// Event sent with the saved preferences after every save.
pub const PREFERENCES_CHANGED: &str = "preferences-changed";

/// The preferences a fresh install starts with (the reset in
/// Preferences → General).
#[tauri::command]
pub fn default_preferences() -> AppPreferences {
    AppPreferences::default()
}

/// A settings file to move Collier's settings to another machine or
/// keep them (wave 2027 B7). Without the recent folders (paths of this
/// machine) and without the MCP token (a secret).
#[derive(serde::Serialize, serde::Deserialize)]
struct SettingsFile {
    collier_settings: u32,
    preferences: AppPreferences,
}

const SETTINGS_FILE_VERSION: u32 = 1;

/// The preferences as they go into a settings file.
fn portable(mut prefs: AppPreferences) -> AppPreferences {
    prefs.recent_repos.clear();
    if let Some(mcp) = prefs.mcp_server.as_mut() {
        mcp.token = None;
    }
    prefs
}

/// The preferences of a settings file (or of a plain copy of
/// `preferences.json`), merged with what only this machine has.
fn merge_imported(text: &str, current: &AppPreferences) -> Result<AppPreferences, String> {
    let mut imported = match serde_json::from_str::<SettingsFile>(text) {
        Ok(file) => file.preferences,
        Err(_) => serde_json::from_str::<AppPreferences>(text)
            .map_err(|e| format!("not a Collier settings file: {e}"))?,
    };
    validate_theme(&imported.theme)?;
    validate_agent_notifications(imported.agent_notifications.as_deref())?;
    imported.rules = imported.rules.sanitized();
    imported.recent_repos = current.recent_repos.clone();
    // The MCP server is a listener on this machine (port, token, on or
    // off): an import never starts, stops or moves it.
    imported.mcp_server = current.mcp_server.clone();
    Ok(imported)
}

/// Writes the settings to `path` (a JSON file the user picked).
#[tauri::command]
pub async fn export_preferences(app: AppHandle, path: String) -> BdResult<()> {
    let prefs_path = get_preferences_path(&app).map_err(|e| BdError::IoError { message: e })?;
    let prefs = load_preferences_inner(&prefs_path).map_err(|e| BdError::IoError { message: e })?;
    let file = SettingsFile {
        collier_settings: SETTINGS_FILE_VERSION,
        preferences: portable(prefs),
    };
    let json = serde_json::to_string_pretty(&file).map_err(|e| BdError::ParseError {
        message: format!("serialize settings: {e}"),
    })?;
    std::fs::write(&path, json).map_err(|e| BdError::IoError {
        message: format!("write {path}: {e}"),
    })
}

/// Reads a settings file and returns the preferences to save; the
/// caller saves them, so they take effect like any other change.
#[tauri::command]
pub async fn import_preferences(app: AppHandle, path: String) -> BdResult<AppPreferences> {
    let text = std::fs::read_to_string(&path).map_err(|e| BdError::IoError {
        message: format!("read {path}: {e}"),
    })?;
    let prefs_path = get_preferences_path(&app).map_err(|e| BdError::IoError { message: e })?;
    let current = load_preferences_inner(&prefs_path).unwrap_or_default();
    merge_imported(&text, &current).map_err(|message| BdError::ParseError { message })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::TempDir;

    fn with_token(token: &str) -> AppPreferences {
        AppPreferences {
            recent_repos: vec!["/here".into()],
            mcp_server: Some(crate::types::McpServerSettings {
                enabled: true,
                port: 47931,
                token: Some(token.into()),
            }),
            ..AppPreferences::default()
        }
    }

    #[test]
    fn a_settings_file_leaves_out_folders_and_the_token() {
        let prefs = portable(with_token("secret"));
        assert!(prefs.recent_repos.is_empty());
        assert_eq!(prefs.mcp_server.unwrap().token, None);
    }

    #[test]
    fn import_keeps_this_machines_folders_and_token() {
        let mut other = portable(with_token("theirs"));
        other.theme = "dark".into();
        if let Some(mcp) = other.mcp_server.as_mut() {
            mcp.enabled = !mcp.enabled;
            mcp.port = 5000;
        }
        other.language = Some("fr".into());
        let text = serde_json::to_string(&SettingsFile {
            collier_settings: 1,
            preferences: other,
        })
        .unwrap();
        let merged = merge_imported(&text, &with_token("mine")).unwrap();
        assert_eq!(merged.theme, "dark");
        assert_eq!(merged.language.as_deref(), Some("fr"));
        assert_eq!(merged.recent_repos, vec!["/here".to_string()]);
        assert_eq!(merged.mcp_server, with_token("mine").mcp_server);
    }

    #[test]
    fn import_takes_a_plain_preferences_copy_and_refuses_junk() {
        let current = AppPreferences::default();
        let merged = merge_imported(
            r#"{"theme":"light","quick_pane_shortcut":null,"language":null}"#,
            &current,
        )
        .unwrap();
        assert_eq!(merged.theme, "light");
        assert!(merge_imported("not json", &current).is_err());
        assert!(merge_imported(
            r#"{"theme":"purple","quick_pane_shortcut":null,"language":null}"#,
            &current
        )
        .is_err());
    }

    #[test]
    fn missing_file_loads_defaults() {
        let dir = TempDir::new().unwrap();
        let prefs = load_preferences_inner(&dir.path().join("preferences.json")).unwrap();
        assert_eq!(prefs.theme, "system");
        assert!(prefs.recent_repos.is_empty());
    }

    #[test]
    fn file_with_removed_default_timeout_secs_still_loads() {
        // Written by builds that still had `default_timeout_secs`.
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("preferences.json");
        fs::write(
            &path,
            r#"{
                "theme": "dark",
                "quick_pane_shortcut": null,
                "language": "de",
                "recent_repos": ["/repo"],
                "bd_path": "~/bin/bd",
                "default_timeout_secs": 30
            }"#,
        )
        .unwrap();

        let prefs = load_preferences_inner(&path).expect("legacy preferences must load");
        assert_eq!(prefs.theme, "dark");
        assert_eq!(prefs.language.as_deref(), Some("de"));
        assert_eq!(prefs.recent_repos, vec!["/repo".to_string()]);
        assert_eq!(prefs.bd_path.as_deref(), Some("~/bin/bd"));

        // Saving drops the obsolete key from disk.
        save_preferences_inner(&path, &prefs).unwrap();
        let raw = fs::read_to_string(&path).unwrap();
        assert!(!raw.contains("default_timeout_secs"));
    }

    /// Codex on PR 374: the UI gets the thresholds in force, not a zero.
    #[test]
    fn zero_rule_thresholds_load_as_their_defaults() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("preferences.json");
        fs::write(
            &path,
            r#"{"theme":"dark","rules":{"orphan_hours":0,"stale_blocked_days":10,"due_soon_hours":0}}"#,
        )
        .unwrap();
        let rules = load_preferences_inner(&path).unwrap().rules;
        let defaults = crate::beads::rules::RuleSettings::default();
        assert_eq!(rules.orphan_hours, defaults.orphan_hours);
        assert_eq!(rules.stale_blocked_days, 10);
        assert_eq!(rules.due_soon_hours, defaults.due_soon_hours);
    }

    #[test]
    fn corrupt_file_is_an_error_not_defaults() {
        // The frontend relies on this: an error result means the file
        // exists but is unreadable, so it must not save over it.
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("preferences.json");
        fs::write(&path, "{ not json").unwrap();
        assert!(load_preferences_inner(&path).is_err());
    }
}
