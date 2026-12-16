//! `collier://` deep links.
//!
//! `collier://issue/<id>` opens an issue in the active workspace,
//! `collier://issue/<id>?repo=<path>` in the workspace at `<path>`
//! (percent-encoded, absolute). The OS hands the URL to the app at
//! launch (macOS event, or argv on Windows/Linux, which the
//! single-instance plugin forwards from a second launch). The webview
//! may not be listening yet at launch, so the target is parked here and
//! the frontend takes it with `take_pending_deep_link` on mount and on
//! every `deep-link` event. Whether `<path>` is a workspace the user
//! knows is the frontend's call (it holds the workspace list).

use std::path::Path;
use std::sync::Mutex;

use serde::Serialize;
use specta::Type;
use tauri::{AppHandle, Emitter, Manager, Runtime, Url};

/// Event the frontend listens to; it carries no payload, the target is
/// fetched with `take_pending_deep_link`.
pub const DEEP_LINK_EVENT: &str = "deep-link";

/// The URL scheme registered in `tauri.conf.json`.
pub const SCHEME: &str = "collier";

/// What a deep link asks the app to open.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
pub struct DeepLinkTarget {
    /// The bd issue id.
    pub issue_id: String,
    /// Absolute path of the workspace the issue lives in; `None` for
    /// the active workspace.
    pub repo: Option<String>,
}

/// The most recent deep link the frontend has not taken yet.
static PENDING: Mutex<Option<DeepLinkTarget>> = Mutex::new(None);

/// The target of `collier://issue/<id>[?repo=<path>]`, or `None` for any
/// other URL. Ids are bd ids (`prefix-hash`, children `prefix-hash.1`),
/// so only ASCII letters, digits, `-`, `_` and `.` are accepted. A
/// `repo` that is not an absolute path makes the whole link invalid.
pub fn parse_issue_link(url: &str) -> Option<DeepLinkTarget> {
    let url = Url::parse(url).ok()?;
    if url.scheme() != SCHEME || url.host_str() != Some("issue") {
        return None;
    }
    let id = url.path().strip_prefix('/')?.trim_end_matches('/');
    let valid = !id.is_empty()
        && id.len() <= 128
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    if !valid {
        return None;
    }
    let repo = match url.query_pairs().find(|(key, _)| key == "repo") {
        None => None,
        Some((_, path)) if !path.is_empty() && Path::new(path.as_ref()).is_absolute() => {
            Some(path.into_owned())
        }
        Some(_) => return None,
    };
    Some(DeepLinkTarget {
        issue_id: id.to_string(),
        repo,
    })
}

/// Park the target of the first usable URL in `urls`. Returns whether
/// one was found.
pub fn store_issue_link<'a>(urls: impl IntoIterator<Item = &'a str>) -> bool {
    let Some(target) = urls.into_iter().find_map(parse_issue_link) else {
        return false;
    };
    log::info!("Deep link to issue {}", target.issue_id);
    *PENDING.lock().unwrap_or_else(|e| e.into_inner()) = Some(target);
    true
}

/// Handle URLs the OS passed in: park the target, bring the main
/// window forward and tell the frontend.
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

/// Take the target of the last deep link, if the frontend has not
/// taken it yet.
#[tauri::command]
pub fn take_pending_deep_link() -> Option<DeepLinkTarget> {
    PENDING.lock().unwrap_or_else(|e| e.into_inner()).take()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn issue(id: &str, repo: Option<&str>) -> Option<DeepLinkTarget> {
        Some(DeepLinkTarget {
            issue_id: id.to_string(),
            repo: repo.map(str::to_string),
        })
    }

    #[test]
    fn parses_issue_links() {
        assert_eq!(
            parse_issue_link("collier://issue/Collier-8pe"),
            issue("Collier-8pe", None)
        );
        assert_eq!(
            parse_issue_link("collier://issue/bd-a1b2.3/"),
            issue("bd-a1b2.3", None)
        );
        assert_eq!(
            parse_issue_link("collier://issue/x-1?from=mail#top"),
            issue("x-1", None)
        );
    }

    #[cfg(unix)]
    #[test]
    fn parses_the_workspace() {
        assert_eq!(
            parse_issue_link("collier://issue/x-1?repo=%2Fhome%2Ffabian%2Fmy%20repo"),
            issue("x-1", Some("/home/fabian/my repo"))
        );
    }

    #[cfg(windows)]
    #[test]
    fn parses_the_workspace() {
        assert_eq!(
            parse_issue_link("collier://issue/x-1?repo=C%3A%5CUsers%5Cf%5Crepo"),
            issue("x-1", Some(r"C:\Users\f\repo"))
        );
    }

    #[test]
    fn rejects_a_relative_or_empty_workspace() {
        for url in [
            "collier://issue/x-1?repo=",
            "collier://issue/x-1?repo=repo",
            "collier://issue/x-1?repo=..%2Fx",
        ] {
            assert_eq!(parse_issue_link(url), None, "{url}");
        }
    }

    #[test]
    fn rejects_other_urls() {
        for url in [
            "https://issue/x-1",
            "collier:issue/x-1",
            "collier://issue/",
            "collier://repo/x-1",
            "collier://issue/x 1",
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
        assert_eq!(take_pending_deep_link(), issue("t-1", None));
        assert_eq!(take_pending_deep_link(), None);
    }
}
