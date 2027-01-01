//! Shared types and validation functions for the Tauri application.

use regex::Regex;
use serde::{Deserialize, Serialize};
use specta::Type;
use std::sync::LazyLock;

/// Default shortcut for the quick pane
pub const DEFAULT_QUICK_PANE_SHORTCUT: &str = "CommandOrControl+Shift+.";

/// Maximum size for recovery data files (10MB)
pub const MAX_RECOVERY_DATA_BYTES: u32 = 10_485_760;

/// Pre-compiled regex pattern for filename validation.
/// Only allows alphanumeric characters, dashes, underscores, and a single extension.
pub static FILENAME_PATTERN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^[a-zA-Z0-9_-]+(\.[a-zA-Z0-9]+)?$")
        .expect("Failed to compile filename regex pattern")
});

// ============================================================================
// Preferences
// ============================================================================

/// Application preferences that persist to disk.
/// Only contains settings that should be saved between sessions.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct AppPreferences {
    pub theme: String,
    /// Global shortcut for quick pane (e.g., "CommandOrControl+Shift+.")
    /// If None, uses the default shortcut
    pub quick_pane_shortcut: Option<String>,
    /// User's preferred language (e.g., "en", "es", "de")
    /// If None, uses system locale detection
    pub language: Option<String>,
    /// Recently-opened beads repository paths, most-recent first. Capped at 10.
    /// `#[serde(default)]` so old `preferences.json` files written before this
    /// field existed still deserialize (they predate the bootstrap flow).
    #[serde(default)]
    pub recent_repos: Vec<String>,
    /// Optional override for the `bd` executable path (`~/` allowed).
    /// When `None`, the runner auto-detects `bd` (PATH, login shell,
    /// well-known install locations). `#[serde(default)]` keeps
    /// pre-existing `preferences.json` files loadable. Edited in
    /// Preferences → General and in the `BdNotInPath` modal.
    #[serde(default)]
    pub bd_path: Option<String>,
    /// Minutes between automatic `bd sync` runs for workspaces with a
    /// Dolt remote. `None` or 0 = off (the default): syncing then only
    /// happens on an explicit click.
    #[serde(default)]
    pub auto_sync_minutes: Option<u32>,
    /// Thresholds of the issue rules (orphaned claims, stale blocked
    /// issues, due soon), held in force by `beads::rules`.
    #[serde(default)]
    pub rules: crate::beads::rules::RuleSettings,
    /// Desktop notifications for agent events (a new question for a
    /// person, an orphaned claim, a new open gate): `"off"`,
    /// `"background"` (only while Collier has no focus) or `"always"`.
    /// `None` means `"background"` (wave 2027 C6).
    #[serde(default)]
    pub agent_notifications: Option<String>,
    /// Collier's read-only MCP server for agents (wave 2027 C7).
    /// `None` = never set up (off).
    #[serde(default)]
    pub mcp_server: Option<McpServerSettings>,
}

/// Settings of the MCP server. The token is kept so agent configs
/// keep working across restarts; a new one is made when it is empty.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct McpServerSettings {
    pub enabled: bool,
    pub port: u16,
    #[serde(default)]
    pub token: Option<String>,
}

impl Default for AppPreferences {
    fn default() -> Self {
        Self {
            theme: "system".to_string(),
            quick_pane_shortcut: None, // None means use default
            language: None,            // None means use system locale
            recent_repos: Vec::new(),
            bd_path: None,
            auto_sync_minutes: None,
            rules: crate::beads::rules::RuleSettings::default(),
            agent_notifications: None,
            mcp_server: None,
        }
    }
}

// `RecoveryError` was a bespoke error enum for the recovery
// commands. v1.0 unified all system commands on the bridge-wide
// `BdError` discriminated union — see `src/beads/types.rs`. The
// recovery.rs file maps its three error cases to:
//   * filename validation → BdError::ParseError
//   * I/O errors          → BdError::IoError
//   * file not found      → BdError::NotFound
//   * data too large      → BdError::ParseError

// ============================================================================
// Validation Functions
// ============================================================================

/// Validates a filename for safe file system operations.
/// Only allows alphanumeric characters, dashes, underscores, and a single extension.
pub fn validate_filename(filename: &str) -> Result<(), String> {
    if filename.is_empty() {
        return Err("Filename cannot be empty".to_string());
    }

    if filename.chars().count() > 100 {
        return Err("Filename too long (max 100 characters)".to_string());
    }

    if !FILENAME_PATTERN.is_match(filename) {
        return Err(
            "Invalid filename: only alphanumeric characters, dashes, underscores, and dots allowed"
                .to_string(),
        );
    }

    Ok(())
}

// Removed in v1.0 — kept unimplemented until v1.1 surfaces a
// string-input form that needs it (issue create description, etc.).
/// Validates theme value.
/// `agent_notifications` is one of `off`, `background`, `always`.
pub fn validate_agent_notifications(mode: Option<&str>) -> Result<(), String> {
    match mode {
        None | Some("off" | "background" | "always") => Ok(()),
        Some(other) => Err(format!(
            "Invalid agent notifications: {other} (must be off, background or always)"
        )),
    }
}

pub fn validate_theme(theme: &str) -> Result<(), String> {
    match theme {
        "light" | "dark" | "system" => Ok(()),
        _ => Err("Invalid theme: must be 'light', 'dark', or 'system'".to_string()),
    }
}

#[cfg(test)]
mod agent_notification_tests {
    use super::*;

    #[test]
    fn accepts_the_three_modes_and_none() {
        for mode in [None, Some("off"), Some("background"), Some("always")] {
            assert!(validate_agent_notifications(mode).is_ok(), "{mode:?}");
        }
        assert!(validate_agent_notifications(Some("loud")).is_err());
        assert_eq!(AppPreferences::default().agent_notifications, None);
    }
}
