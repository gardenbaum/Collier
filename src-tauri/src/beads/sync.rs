//! Read-only Dolt sync status for the sync view.
//!
//! Two commands with very different costs:
//!   - [`bd_sync_status`] is local and cheap (about half a second in
//!     total): `bd --readonly vc status` (branch, commit), `bd --readonly
//!     dolt remote list` (configured remotes), `bd --readonly diff HEAD
//!     WORKING` (uncommitted issue changes) and `.beads/push-state.json`
//!     (last auto-push). The view runs it on open and with every bd data
//!     refresh.
//!   - [`bd_sync_check_remotes`] runs `bd federation status`, which
//!     fetches from every Dolt remote to count commits ahead / behind and
//!     holds the database lock meanwhile (an unreachable remote blocks
//!     every other bd call for ~30 s). Network access happens only on
//!     explicit user action: the view calls it from its "Check remotes"
//!     button only. bd fetches but never merges.
//!
//! Nothing here pulls, pushes or commits; syncing stays in the CLI
//! (`bd sync`).

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::beads::{envelope, runner, BdError, BdResult};

/// A configured Dolt remote.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SyncRemote {
    pub name: String,
    pub url: String,
}

/// The local, network-free part of the sync view.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    /// Current Dolt branch.
    pub branch: String,
    /// Current Dolt commit hash.
    pub commit: String,
    /// Issues changed in the Dolt working set but not committed yet.
    pub uncommitted_issues: u32,
    pub remotes: Vec<SyncRemote>,
    /// RFC 3339 time of the last successful Dolt *auto*-push from this
    /// clone (bd's push after a write); null when it never auto-pushed.
    /// A manual `bd sync` / `bd dolt push` does not update it.
    pub last_push: Option<String>,
}

/// Result of checking one remote with `bd federation status`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoteCheck {
    pub name: String,
    pub url: String,
    /// Local commits not on the remote; null when bd could not compare
    /// (remote unreachable or without data).
    pub ahead: Option<u32>,
    /// Remote commits not merged locally; null when unknown.
    pub behind: Option<u32>,
    pub has_conflicts: bool,
    pub reachable: bool,
    /// Why the remote could not be reached, if bd says so.
    pub reach_error: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RawVcStatus {
    #[serde(default)]
    branch: String,
    #[serde(default)]
    commit: String,
}

#[derive(Debug, Deserialize)]
struct RawRemote {
    name: String,
    #[serde(default)]
    url: String,
}

/// `data` of `bd federation status --json`. bd 1.3.4 serialises the Go
/// structs without json tags, hence the PascalCase keys.
#[derive(Debug, Deserialize)]
struct RawFederationStatus {
    #[serde(default)]
    peers: Option<Vec<RawPeer>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "PascalCase")]
struct RawPeer {
    #[serde(rename = "URL", default)]
    url: String,
    #[serde(default)]
    reachable: bool,
    #[serde(default)]
    reach_error: String,
    status: RawPeerStatus,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "PascalCase")]
struct RawPeerStatus {
    peer: String,
    // -1 when bd could not compare histories.
    #[serde(default)]
    local_ahead: i64,
    #[serde(default)]
    local_behind: i64,
    #[serde(default)]
    has_conflicts: bool,
}

#[derive(Debug, Deserialize)]
struct RawPushState {
    last_push: Option<String>,
}

/// Collect the local sync status of the workspace at `cwd`. Every bd
/// call runs with `--readonly` and none of them contacts a remote. The
/// calls run one after another: in parallel they contend for the
/// embedded Dolt lock and take longer in total (measured ~0.8 s vs.
/// ~0.45 s).
#[tauri::command]
pub async fn bd_sync_status(cwd: String) -> BdResult<SyncStatus> {
    let path = PathBuf::from(&cwd);
    let vc: RawVcStatus =
        runner::run_bd_envelope(&["--readonly", "vc", "status", "--json"], &path).await?;
    let remotes: Option<Vec<RawRemote>> =
        runner::run_bd_envelope(&["--readonly", "dolt", "remote", "list", "--json"], &path).await?;
    let diff = runner::run_bd(&["--readonly", "diff", "HEAD", "WORKING", "--json"], &path).await?;
    Ok(SyncStatus {
        branch: vc.branch,
        commit: vc.commit,
        uncommitted_issues: count_uncommitted(diff)?,
        remotes: remotes_from_raw(remotes),
        last_push: read_last_push(&path),
    })
}

/// Fetch every Dolt remote of `cwd` and compare histories (`bd
/// federation status --json`). Slow and network-bound: only on an
/// explicit user action.
#[tauri::command]
pub async fn bd_sync_check_remotes(cwd: String) -> BdResult<Vec<RemoteCheck>> {
    let raw: RawFederationStatus =
        runner::run_bd_envelope(&["federation", "status", "--json"], Path::new(&cwd)).await?;
    Ok(remote_checks_from_raw(raw))
}

fn remotes_from_raw(raw: Option<Vec<RawRemote>>) -> Vec<SyncRemote> {
    raw.unwrap_or_default()
        .into_iter()
        .map(|r| SyncRemote {
            name: r.name,
            url: r.url,
        })
        .collect()
}

/// `bd diff HEAD WORKING --json` lists one entry per changed issue, but
/// prints plain text (`No changes between HEAD and WORKING`) instead of
/// JSON when there is nothing to list.
fn count_uncommitted(output: runner::BdOutput) -> BdResult<u32> {
    match output {
        runner::BdOutput::Json { value } => {
            let changes: Option<Vec<serde_json::Value>> = envelope::extract(value)?;
            Ok(changes.map_or(0, |c| u32::try_from(c.len()).unwrap_or(u32::MAX)))
        }
        runner::BdOutput::Text { value } if value.trim_start().starts_with("No changes") => Ok(0),
        runner::BdOutput::Text { value } => Err(BdError::ParseError {
            message: format!("bd diff HEAD WORKING: expected JSON, got text: {value}"),
        }),
    }
}

fn remote_checks_from_raw(raw: RawFederationStatus) -> Vec<RemoteCheck> {
    raw.peers
        .unwrap_or_default()
        .into_iter()
        .map(|p| RemoteCheck {
            name: p.status.peer,
            url: p.url,
            ahead: u32::try_from(p.status.local_ahead).ok(),
            behind: u32::try_from(p.status.local_behind).ok(),
            has_conflicts: p.status.has_conflicts,
            reachable: p.reachable,
            reach_error: (!p.reach_error.is_empty()).then_some(p.reach_error),
        })
        .collect()
}

/// `last_push` from `<cwd>/.beads/push-state.json`, which bd's Dolt
/// auto-push writes; a missing or unreadable file means "never
/// auto-pushed from here".
fn read_last_push(cwd: &Path) -> Option<String> {
    let text = std::fs::read_to_string(cwd.join(".beads").join("push-state.json")).ok()?;
    serde_json::from_str::<RawPushState>(&text)
        .ok()?
        .last_push
        .filter(|s| !s.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// Captured from bd 1.3.4 (`BD_JSON_ENVELOPE=1 bd --readonly vc status --json`).
    #[test]
    fn parses_captured_vc_status() {
        let vc: RawVcStatus = envelope::extract(json!({
            "data": { "branch": "main", "commit": "2fm8rrn18u9l00jlaplfks86dr9emveb" },
            "schema_version": 1
        }))
        .expect("parses");
        assert_eq!(vc.branch, "main");
        assert_eq!(vc.commit, "2fm8rrn18u9l00jlaplfks86dr9emveb");
    }

    /// Captured from bd 1.3.4 (`BD_JSON_ENVELOPE=1 bd --readonly dolt
    /// remote list --json`).
    #[test]
    fn parses_captured_remote_list() {
        let remotes = envelope::extract(json!({
            "data": [
                {
                    "name": "origin",
                    "url": "https://dolt.example/Collier",
                    "sql_url": "https://dolt.example/Collier",
                    "status": "ok"
                }
            ],
            "schema_version": 1
        }))
        .map(remotes_from_raw)
        .expect("parses");
        assert_eq!(
            remotes,
            vec![SyncRemote {
                name: "origin".to_string(),
                url: "https://dolt.example/Collier".to_string(),
            }]
        );
        for empty in [json!([]), json!(null)] {
            let remotes = envelope::extract(json!({ "data": empty, "schema_version": 1 }))
                .map(remotes_from_raw)
                .expect("parses");
            assert!(remotes.is_empty());
        }
    }

    /// Captured from bd 1.3.4 (`BD_JSON_ENVELOPE=1 bd --readonly diff
    /// HEAD WORKING --json`) with one uncommitted new issue.
    #[test]
    fn counts_uncommitted_issue_changes() {
        let output = runner::BdOutput::Json {
            value: json!({
                "data": [
                    {
                        "IssueID": "fx-cqn",
                        "DiffType": "added",
                        "OldValue": null,
                        "NewValue": { "id": "fx-cqn", "title": "uncommitted", "status": "open" }
                    }
                ],
                "schema_version": 1
            }),
        };
        assert_eq!(count_uncommitted(output).expect("counts"), 1);
    }

    /// bd prints text, not JSON, when the working set is clean.
    #[test]
    fn clean_working_set_text_is_zero() {
        let output = runner::BdOutput::Text {
            value: "No changes between HEAD and WORKING\n".to_string(),
        };
        assert_eq!(count_uncommitted(output).expect("counts"), 0);
    }

    #[test]
    fn unexpected_diff_text_is_parse_error() {
        let output = runner::BdOutput::Text {
            value: "something else".to_string(),
        };
        assert!(matches!(
            count_uncommitted(output),
            Err(BdError::ParseError { .. })
        ));
    }

    /// Captured from bd 1.3.4 (`BD_JSON_ENVELOPE=1 bd federation status
    /// --json`) on a clone one commit behind its file:// remote, merged
    /// with an unreachable second remote (ahead/behind -1).
    #[test]
    fn parses_captured_federation_status() {
        let checks = envelope::extract(json!({
            "data": {
                "peers": [
                    {
                        "Status": {
                            "Peer": "origin",
                            "LastSync": "0001-01-01T00:00:00Z",
                            "LocalAhead": 0,
                            "LocalBehind": 1,
                            "HasConflicts": false
                        },
                        "URL": "file:///tmp/remote",
                        "Reachable": true,
                        "ReachError": ""
                    },
                    {
                        "Status": {
                            "Peer": "mirror",
                            "LastSync": "0001-01-01T00:00:00Z",
                            "LocalAhead": -1,
                            "LocalBehind": -1,
                            "HasConflicts": true
                        },
                        "URL": "https://dolt.example/x",
                        "Reachable": false,
                        "ReachError": "dial tcp: no such host"
                    }
                ],
                "pendingChanges": 1
            },
            "schema_version": 1
        }))
        .map(remote_checks_from_raw)
        .expect("parses");
        assert_eq!(checks.len(), 2);
        let origin = &checks[0];
        assert_eq!(origin.name, "origin");
        assert_eq!(origin.url, "file:///tmp/remote");
        assert_eq!(origin.ahead, Some(0));
        assert_eq!(origin.behind, Some(1));
        assert!(origin.reachable);
        assert_eq!(origin.reach_error, None);
        let mirror = &checks[1];
        assert_eq!(mirror.ahead, None);
        assert_eq!(mirror.behind, None);
        assert!(mirror.has_conflicts);
        assert!(!mirror.reachable);
        assert_eq!(
            mirror.reach_error.as_deref(),
            Some("dial tcp: no such host")
        );
    }

    /// No Dolt remote configured: bd 1.3.4 emits `"peers": []`.
    #[test]
    fn no_peers_is_empty_list() {
        for peers in [json!([]), json!(null)] {
            let checks = envelope::extract(json!({
                "data": { "peers": peers, "pendingChanges": 0 },
                "schema_version": 1
            }))
            .map(remote_checks_from_raw)
            .expect("parses");
            assert!(checks.is_empty());
        }
    }

    /// Without the envelope the parse must fail loudly instead of
    /// showing an empty status.
    #[test]
    fn bare_output_is_parse_error() {
        assert!(matches!(
            envelope::extract::<RawFederationStatus>(json!({ "peers": [] })),
            Err(BdError::ParseError { .. })
        ));
        assert!(matches!(
            envelope::extract::<RawVcStatus>(json!({ "branch": "main", "commit": "x" })),
            Err(BdError::ParseError { .. })
        ));
    }

    #[test]
    fn reads_last_push_from_push_state() {
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::create_dir(dir.path().join(".beads")).expect("mkdir");
        std::fs::write(
            dir.path().join(".beads").join("push-state.json"),
            r#"{ "last_push": "2026-12-10T21:05:22Z", "last_commit": "h1uv" }"#,
        )
        .expect("write");
        assert_eq!(
            read_last_push(dir.path()).as_deref(),
            Some("2026-12-10T21:05:22Z")
        );
    }

    #[test]
    fn missing_or_broken_push_state_is_none() {
        let dir = tempfile::tempdir().expect("tempdir");
        assert_eq!(read_last_push(dir.path()), None);
        std::fs::create_dir(dir.path().join(".beads")).expect("mkdir");
        std::fs::write(dir.path().join(".beads").join("push-state.json"), "{").expect("write");
        assert_eq!(read_last_push(dir.path()), None);
    }
}
