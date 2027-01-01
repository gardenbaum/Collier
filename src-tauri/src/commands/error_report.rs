//! Error reports and crash protection (wave 2027 B8).
//!
//! Collier never sends anything by itself. An error report is plain
//! text the user sees in full, then copies, saves or pastes into a
//! GitHub issue. It holds the versions (Collier, OS, bd), the crash if
//! there was one and the last errors of this session, with the home
//! folder shortened to `~` and known secrets (MCP token, Dolt remote
//! password) replaced.
//!
//! Crash protection on the Rust side is a panic hook: it writes the
//! panic with a backtrace to `<APPLOCALDATA>/logs/last-panic.txt`. On
//! the next start the frontend calls `take_last_panic`, which reads
//! and removes the file, and offers a report for it.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager};

use crate::beads::types::{BdError, BdResult};

/// Where the panic hook writes. Set once in `setup`.
static PANIC_FILE: OnceLock<PathBuf> = OnceLock::new();

/// The panic of the last run, once `take_last_panic` has read it, so a
/// report built later still includes it.
static LAST_PANIC: Mutex<Option<String>> = Mutex::new(None);

const PANIC_FILE_NAME: &str = "last-panic.txt";

/// Install the panic hook. The default hook still runs (stderr).
pub fn install_panic_hook(app: &AppHandle) {
    if let Ok(dir) = app.path().app_local_data_dir() {
        let _ = PANIC_FILE.set(dir.join("logs").join(PANIC_FILE_NAME));
    }
    let version = app.package_info().version.to_string();
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if let Some(path) = PANIC_FILE.get() {
            let text = panic_text(&version, &info.to_string());
            if let Some(parent) = path.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            let _ = std::fs::write(path, text);
        }
        default(info);
    }));
}

fn panic_text(version: &str, message: &str) -> String {
    let backtrace = std::backtrace::Backtrace::force_capture();
    let when = chrono::Local::now().to_rfc3339();
    format!("Collier {version} panicked at {when}\n{message}\n\n{backtrace}")
}

/// Read and remove the panic file of the last run. `None` when the
/// last run ended normally.
#[tauri::command]
pub fn take_last_panic() -> Option<String> {
    let text = take_panic_file(PANIC_FILE.get()?)?;
    if let Ok(mut last) = LAST_PANIC.lock() {
        *last = Some(text.clone());
    }
    Some(text)
}

fn take_panic_file(path: &Path) -> Option<String> {
    let text = std::fs::read_to_string(path).ok()?;
    let _ = std::fs::remove_file(path);
    let text = text.trim().to_string();
    (!text.is_empty()).then_some(text)
}

/// What the frontend adds to a report.
#[derive(Debug, Clone, Default, Serialize, Deserialize, Type)]
pub struct ReportInput {
    /// The last errors of this session, newest last.
    pub recent_errors: Vec<String>,
    /// A crash of the interface (message, stack, component stack).
    pub crash: Option<String>,
    /// The view that was open.
    pub view: Option<String>,
}

/// Build the report text. Nothing leaves the computer.
#[tauri::command]
pub async fn build_error_report(app: AppHandle, input: ReportInput) -> BdResult<String> {
    let version = app.package_info().version.to_string();
    let bd = crate::beads::runner::check_bd_version()
        .await
        .map(|(a, b, c)| format!("{a}.{b}.{c}"))
        .unwrap_or_else(|_| "not found".to_string());
    let panic = LAST_PANIC.lock().ok().and_then(|p| p.clone());
    let facts = ReportFacts {
        version,
        os: format!(
            "{} {} ({})",
            tauri_plugin_os::platform(),
            tauri_plugin_os::version(),
            tauri_plugin_os::arch()
        ),
        bd,
        when: chrono::Local::now().to_rfc3339(),
    };
    let text = report_text(&facts, &input, panic.as_deref());
    Ok(redact(&text, &secrets(&app)))
}

/// Write a report to the file the user picked.
#[tauri::command]
pub async fn save_error_report(path: String, text: String) -> BdResult<()> {
    std::fs::write(&path, text).map_err(|e| BdError::IoError {
        message: format!("write {path}: {e}"),
    })
}

struct ReportFacts {
    version: String,
    os: String,
    bd: String,
    when: String,
}

fn fenced(title: &str, body: &str) -> String {
    format!("### {title}\n\n```\n{}\n```\n\n", body.trim())
}

fn report_text(facts: &ReportFacts, input: &ReportInput, panic: Option<&str>) -> String {
    let mut out = String::from("## Collier error report\n\n");
    out.push_str(&format!("- Collier: {}\n", facts.version));
    out.push_str(&format!("- System: {}\n", facts.os));
    out.push_str(&format!("- bd: {}\n", facts.bd));
    if let Some(view) = input.view.as_deref().filter(|v| !v.is_empty()) {
        out.push_str(&format!("- View: {view}\n"));
    }
    out.push_str(&format!("- Time: {}\n\n", facts.when));
    out.push_str("### What happened\n\n(Describe what you did just before.)\n\n");
    if let Some(crash) = input.crash.as_deref().filter(|c| !c.trim().is_empty()) {
        out.push_str(&fenced("Interface crash", crash));
    }
    if let Some(panic) = panic {
        out.push_str(&fenced("Crash of the last run", panic));
    }
    if !input.recent_errors.is_empty() {
        let recent: Vec<&str> = input
            .recent_errors
            .iter()
            .rev()
            .take(MAX_RECENT_ERRORS)
            .rev()
            .map(String::as_str)
            .collect();
        out.push_str(&fenced("Recent errors", &recent.join("\n")));
    }
    out
}

const MAX_RECENT_ERRORS: usize = 30;

/// What to hide: the home folder (→ `~`) and secret values.
struct Secrets {
    home: Option<String>,
    values: Vec<String>,
}

fn secrets(app: &AppHandle) -> Secrets {
    let home = app
        .path()
        .home_dir()
        .ok()
        .map(|h| h.to_string_lossy().into_owned());
    let mut values = Vec::new();
    if let Ok(path) = super::preferences::get_preferences_path(app) {
        if let Ok(prefs) = super::preferences::load_preferences_inner(&path) {
            if let Some(token) = prefs.mcp_server.and_then(|m| m.token) {
                values.push(token);
            }
        }
    }
    for key in ["DOLT_REMOTE_PASSWORD", "BEADS_DOLT_PASSWORD"] {
        if let Ok(value) = std::env::var(key) {
            values.push(value);
        }
    }
    Secrets { home, values }
}

fn redact(text: &str, secrets: &Secrets) -> String {
    let mut out = text.to_string();
    for value in secrets.values.iter().filter(|v| v.len() >= 4) {
        out = out.replace(value.as_str(), "[hidden]");
    }
    if let Some(home) = secrets.home.as_deref().filter(|h| h.len() > 1) {
        out = out.replace(home, "~");
    }
    // Credentials in URLs (https://user:pass@host).
    url_credentials()
        .replace_all(&out, "$1[hidden]@")
        .into_owned()
}

fn url_credentials() -> &'static regex::Regex {
    static RE: OnceLock<regex::Regex> = OnceLock::new();
    RE.get_or_init(|| regex::Regex::new(r"([a-z][a-z0-9+.-]*://)[^/\s:@]+:[^/\s@]+@").unwrap())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn facts() -> ReportFacts {
        ReportFacts {
            version: "0.7.7".into(),
            os: "linux 6.1 (x86_64)".into(),
            bd: "1.5.1".into(),
            when: "2027-01-01T10:00:00+01:00".into(),
        }
    }

    #[test]
    fn the_report_holds_versions_crash_and_the_last_errors() {
        let input = ReportInput {
            recent_errors: (0..40).map(|i| format!("error {i}")).collect(),
            crash: Some("TypeError: x is undefined".into()),
            view: Some("list".into()),
        };
        let text = report_text(&facts(), &input, Some("panicked at main.rs"));
        assert!(text.contains("- Collier: 0.7.7"));
        assert!(text.contains("- bd: 1.5.1"));
        assert!(text.contains("- View: list"));
        assert!(text.contains("### Interface crash"));
        assert!(text.contains("### Crash of the last run"));
        assert!(text.contains("error 39"));
        assert!(text.contains("error 10"));
        assert!(!text.contains("error 9\n"));
    }

    #[test]
    fn an_empty_report_has_no_empty_sections() {
        let text = report_text(&facts(), &ReportInput::default(), None);
        assert!(!text.contains("### Recent errors"));
        assert!(!text.contains("crash"));
    }

    #[test]
    fn redact_hides_home_secrets_and_url_credentials() {
        let secrets = Secrets {
            home: Some("/home/fabian".into()),
            values: vec!["s3cr3t-token".into(), "ab".into()],
        };
        let text = "open /home/fabian/work failed; token s3cr3t-token; \
                    remote https://bob:pw@dolt.example.com/db; ab stays";
        let out = redact(text, &secrets);
        assert_eq!(
            out,
            "open ~/work failed; token [hidden]; \
             remote https://[hidden]@dolt.example.com/db; ab stays"
        );
    }

    #[test]
    fn the_panic_file_is_read_once() {
        let dir = tempfile::TempDir::new().unwrap();
        let path = dir.path().join(PANIC_FILE_NAME);
        assert_eq!(take_panic_file(&path), None);
        std::fs::write(&path, "boom\n").unwrap();
        assert_eq!(take_panic_file(&path).as_deref(), Some("boom"));
        assert!(!path.exists());
        assert!(panic_text("0.7.7", "boom").starts_with("Collier 0.7.7 panicked at "));
    }
}
