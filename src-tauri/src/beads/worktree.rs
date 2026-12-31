//! `bd worktree list --json` — read-only worktree surface.
//!
//! bd 1.3.4 lists every git worktree of the repository together with
//! its beads configuration state. The worktree view renders that list
//! and marks the row whose path is the open workspace. Creating and
//! removing worktrees stays in the CLI; the GUI only reads.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::beads::{runner, BdError, BdResult};

/// One element of the `bd worktree list --json` array, as bd emits it.
///
/// ```json
/// { "name": "Collier-s1-theme", "path": "/…/Collier-s1-theme",
///   "branch": "fix/theme", "is_main": false, "beads_state": "local" }
/// ```
///
/// `branch` is the empty string for a detached HEAD.
#[derive(Debug, Deserialize)]
struct RawWorktree {
    name: String,
    path: String,
    #[serde(default)]
    branch: String,
    #[serde(default)]
    is_main: bool,
    #[serde(default)]
    beads_state: String,
}

/// A worktree row for the GUI.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeEntry {
    /// Directory name of the worktree.
    pub name: String,
    /// Absolute path as reported by git.
    pub path: String,
    /// Checked-out branch; null for a detached HEAD.
    pub branch: Option<String>,
    /// `true` for the main working tree (the one owning `.git`).
    pub is_main: bool,
    /// How the worktree reaches the beads database. bd 1.3.4 emits
    /// `shared` (main repo), `redirect` (redirect file to the main
    /// database), `local` (own `.beads` directory) and `none`. Kept as a
    /// string so a new state from a later bd renders instead of failing
    /// the whole list.
    pub beads_state: String,
    /// `true` when this worktree is the workspace Collier has open.
    pub is_current: bool,
}

/// Run `bd worktree list --json` in `cwd`.
#[tauri::command]
pub async fn bd_worktree_list(cwd: String) -> BdResult<Vec<WorktreeEntry>> {
    let path = PathBuf::from(&cwd);
    match runner::run_bd(&["worktree", "list", "--json"], &path).await? {
        runner::BdOutput::Json { value } => parse_worktree_list(value, &path),
        runner::BdOutput::Text { value } => Err(BdError::ParseError {
            message: format!("bd worktree list: expected JSON, got text: {value}"),
        }),
    }
}

/// Parse the bare `bd worktree list --json` array and flag the row
/// whose path resolves to `cwd`.
pub fn parse_worktree_list(value: serde_json::Value, cwd: &Path) -> BdResult<Vec<WorktreeEntry>> {
    let raw: Vec<RawWorktree> = serde_json::from_value(value).map_err(|e| BdError::ParseError {
        message: format!("bd worktree list: failed to parse array: {e}"),
    })?;
    let current = canonical(cwd);
    Ok(raw
        .into_iter()
        .map(|w| WorktreeEntry {
            is_current: canonical(Path::new(&w.path)) == current,
            branch: (!w.branch.is_empty()).then_some(w.branch),
            name: w.name,
            path: w.path,
            is_main: w.is_main,
            beads_state: w.beads_state,
        })
        .collect())
}

/// git reports `/private/tmp/…` on macOS while the workspace may be
/// stored as `/tmp/…`; resolve symlinks so both compare equal. Paths
/// that no longer exist (a pruned worktree) compare verbatim.
fn canonical(path: &Path) -> PathBuf {
    std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// Captured from bd 1.3.4 (`bd worktree list --json`) in a repo
    /// with the main tree, a linked worktree on a branch and a
    /// detached-HEAD worktree.
    fn sample() -> serde_json::Value {
        json!([
            {
                "name": "Collier",
                "path": "/repo/Collier",
                "branch": "main",
                "is_main": true,
                "beads_state": "shared"
            },
            {
                "name": "Collier-s1-theme",
                "path": "/repo/Collier-s1-theme",
                "branch": "fix/theme-light-contrast",
                "is_main": false,
                "beads_state": "local"
            },
            {
                "name": "Collier-detached",
                "path": "/repo/Collier-detached",
                "branch": "",
                "is_main": false,
                "beads_state": "none"
            }
        ])
    }

    #[test]
    fn parses_captured_bd_output() {
        let entries = parse_worktree_list(sample(), Path::new("/elsewhere")).expect("parses");
        assert_eq!(entries.len(), 3);
        assert_eq!(entries[0].name, "Collier");
        assert!(entries[0].is_main);
        assert_eq!(entries[0].branch.as_deref(), Some("main"));
        assert_eq!(entries[0].beads_state, "shared");
        assert_eq!(
            entries[1].branch.as_deref(),
            Some("fix/theme-light-contrast")
        );
        assert_eq!(entries[1].beads_state, "local");
        assert!(!entries[1].is_main);
        assert!(entries.iter().all(|e| !e.is_current));
    }

    #[test]
    fn empty_branch_is_detached_head() {
        let entries = parse_worktree_list(sample(), Path::new("/elsewhere")).expect("parses");
        assert_eq!(entries[2].branch, None);
    }

    #[test]
    fn marks_row_matching_cwd_as_current() {
        let entries =
            parse_worktree_list(sample(), Path::new("/repo/Collier-s1-theme")).expect("parses");
        let current: Vec<&str> = entries
            .iter()
            .filter(|e| e.is_current)
            .map(|e| e.name.as_str())
            .collect();
        assert_eq!(current, vec!["Collier-s1-theme"]);
    }

    /// git prints the symlink-resolved path (`/private/tmp/…` on macOS)
    /// while the workspace path may go through the symlink; both must
    /// still match.
    #[cfg(unix)]
    #[test]
    fn current_match_resolves_symlinks() {
        let dir = tempfile::tempdir().expect("tempdir");
        let real = dir.path().join("real");
        std::fs::create_dir(&real).expect("mkdir");
        let link = dir.path().join("link");
        std::os::unix::fs::symlink(&real, &link).expect("symlink");
        let real_canonical = std::fs::canonicalize(&real).expect("canonicalize");
        let value = json!([{
            "name": "real",
            "path": real_canonical.to_string_lossy(),
            "branch": "main",
            "is_main": true,
            "beads_state": "shared"
        }]);
        let entries = parse_worktree_list(value, &link).expect("parses");
        assert!(entries[0].is_current);
    }

    #[test]
    fn empty_array_is_empty_list() {
        let entries = parse_worktree_list(json!([]), Path::new("/repo")).expect("parses");
        assert!(entries.is_empty());
    }

    #[test]
    fn non_array_is_parse_error() {
        let err = parse_worktree_list(json!({ "is_worktree": false }), Path::new("/repo"))
            .expect_err("object is not a worktree list");
        assert!(matches!(err, BdError::ParseError { .. }));
    }
}
