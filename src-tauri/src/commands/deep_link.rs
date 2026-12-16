//! `collier://` deep links.
//!
//! `collier://issue/<id>` opens an issue in the active workspace. The
//! OS hands the URL to the app at launch (macOS event, or argv on
//! Windows/Linux, which the single-instance plugin forwards from a
//! second launch). The webview may not be listening yet at launch, so
//! the id is parked here and the frontend takes it with
//! `take_pending_deep_link` on mount and on every `deep-link` event.

use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager, Runtime};

/// Event the frontend listens to; it carries no payload, the id is
/// fetched with `take_pending_deep_link`.
pub const DEEP_LINK_EVENT: &str = "deep-link";

/// The URL scheme registered in `tauri.conf.json`.
pub const SCHEME: &str = "collier";

/// The most recent issue id from a deep link that the frontend has not
/// taken yet.
static PENDING_ISSUE: Mutex<Option<String>> = Mutex::new(None);

/// The issue id in `collier://issue/<id>`, or `None` for any other URL.
/// Ids are bd ids (`prefix-hash`, children `prefix-hash.1`), so only
/// ASCII letters, digits, `-`, `_` and `.` are accepted.
pub fn parse_issue_link(url: &str) -> Option<String> {
    let rest = url.strip_prefix(SCHEME)?.strip_prefix("://")?;
    let rest = rest.split(['?', '#']).next().unwrap_or_default();
    let id = rest.strip_prefix("issue/")?.trim_end_matches('/');
    let valid = !id.is_empty()
        && id.len() <= 128
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    valid.then(|| id.to_string())
}

/// Park the issue from the first usable URL in `urls`. Returns whether
/// one was found.
pub fn store_issue_link<'a>(urls: impl IntoIterator<Item = &'a str>) -> bool {
    let Some(id) = urls.into_iter().find_map(parse_issue_link) else {
        return false;
    };
    log::info!("Deep link to issue {id}");
    *PENDING_ISSUE.lock().unwrap_or_else(|e| e.into_inner()) = Some(id);
    true
}

/// Handle URLs the OS passed in: park the issue, bring the main window
/// forward and tell the frontend.
pub fn handle_urls<'a, R: Runtime>(app: &AppHandle<R>, urls: impl IntoIterator<Item = &'a str>) {
    if !store_issue_link(urls) {
        return;
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    if let Err(e) = app.emit(DEEP_LINK_EVENT, ()) {
        log::warn!("Failed to emit {DEEP_LINK_EVENT}: {e}");
    }
}

/// Take the issue id of the last deep link, if the frontend has not
/// taken it yet.
#[tauri::command]
pub fn take_pending_deep_link() -> Option<String> {
    PENDING_ISSUE
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_issue_links() {
        assert_eq!(
            parse_issue_link("collier://issue/Collier-8pe").as_deref(),
            Some("Collier-8pe")
        );
        assert_eq!(
            parse_issue_link("collier://issue/bd-a1b2.3/").as_deref(),
            Some("bd-a1b2.3")
        );
        assert_eq!(
            parse_issue_link("collier://issue/x-1?from=mail#top").as_deref(),
            Some("x-1")
        );
    }

    #[test]
    fn rejects_other_urls() {
        for url in [
            "https://issue/x-1",
            "collier:issue/x-1",
            "collier://issue/",
            "collier://repo/x-1",
            "collier://issue/x 1",
            "collier://issue/../etc",
            "collier://issue/a/b",
        ] {
            assert_eq!(parse_issue_link(url), None, "{url}");
        }
        assert_eq!(
            parse_issue_link(&format!("collier://issue/{}", "a".repeat(129))),
            None
        );
    }

    #[test]
    fn pending_link_is_taken_once() {
        assert!(!store_issue_link(["https://example.com"]));
        assert!(store_issue_link([
            "nope",
            "collier://issue/t-1",
            "collier://issue/t-2"
        ]));
        assert_eq!(take_pending_deep_link().as_deref(), Some("t-1"));
        assert_eq!(take_pending_deep_link(), None);
    }
}
