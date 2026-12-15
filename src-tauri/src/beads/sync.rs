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
//!
//! [`bd_sync_run`] is the only writer: on an explicit user action (or
//! the opt-in auto-sync timer) it runs `bd sync` (pull, conflict check,
//! `is_blocked` repair, push), `bd dolt pull` or `bd dolt push` against
//! one named remote. Runs are serialised per process so a timer tick
//! never overlaps a button press.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::beads::storage::{self, RemoteKind, StorageInfo};
use crate::beads::{envelope, runner, BdError, BdResult};

/// A configured Dolt remote.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SyncRemote {
    pub name: String,
    pub url: String,
    pub kind: RemoteKind,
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
    /// Embedded Dolt or which kind of SQL server holds the issues.
    pub storage: StorageInfo,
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
        storage: storage::read_storage(&path),
    })
}

/// Just the configured Dolt remotes (`bd --readonly dolt remote list`):
/// local and cheap, for the header sync button and auto-sync, which
/// only need to know whether and where to sync.
#[tauri::command]
pub async fn bd_sync_remotes(cwd: String) -> BdResult<Vec<SyncRemote>> {
    let remotes: Option<Vec<RawRemote>> = runner::run_bd_envelope(
        &["--readonly", "dolt", "remote", "list", "--json"],
        Path::new(&cwd),
    )
    .await?;
    Ok(remotes_from_raw(remotes))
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

/// Which exchange with a remote [`bd_sync_run`] performs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum SyncAction {
    /// `bd sync`: pull, conflict check, `is_blocked` repair, push.
    Sync,
    /// `bd dolt pull`: fetch and merge only.
    Pull,
    /// `bd dolt push`: publish local commits only.
    Push,
    /// `bd dolt pull --strategy ours`: settle conflicts keeping the
    /// local version (embedded storage only).
    PullKeepLocal,
    /// `bd dolt pull --strategy theirs`: settle conflicts taking the
    /// remote version (embedded storage only).
    PullTakeRemote,
}

/// How a [`bd_sync_run`] ended, short of a hard error.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum SyncOutcome {
    /// Done (or nothing to do).
    Ok,
    /// Both sides changed the same data; nothing was pushed. Settle it
    /// with `PullKeepLocal` / `PullTakeRemote` or in the CLI.
    Conflict,
    /// Push race or another writer busy; retry later (`bd sync` exit 3).
    Busy,
    /// A stuck uncommitted working set blocks publishing (exit 4).
    Stuck,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SyncRunResult {
    pub outcome: SyncOutcome,
    /// Tables in conflict, as `bd sync` reports them.
    pub conflicts: Vec<String>,
    /// bd's own summary or message, for the status line.
    pub message: String,
}

#[derive(Debug, Default, Deserialize)]
struct RawSyncResult {
    #[serde(default)]
    status: String,
    #[serde(default)]
    conflicts: Option<Vec<String>>,
    #[serde(default)]
    error: Option<String>,
}

/// Serialises sync runs: two concurrent pulls into the same embedded
/// store would only fight over its lock.
static SYNC_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Exchange data with the Dolt remote `remote` of the workspace at
/// `cwd`. Every variant names the remote explicitly, so bd never
/// adopts a git origin as a new remote behind the user's back.
#[tauri::command]
pub async fn bd_sync_run(
    cwd: String,
    action: SyncAction,
    remote: String,
) -> BdResult<SyncRunResult> {
    if remote.trim().is_empty() || remote.starts_with('-') {
        return Err(BdError::ParseError {
            message: format!("invalid remote name: {remote:?}"),
        });
    }
    let _guard = SYNC_LOCK.lock().await;
    let path = PathBuf::from(&cwd);
    let args: Vec<&str> = match action {
        SyncAction::Sync => vec!["sync", "--remote", &remote, "--json"],
        SyncAction::Pull => vec!["dolt", "pull", "--remote", &remote],
        SyncAction::Push => vec!["dolt", "push", "--remote", &remote, "--no-adopt"],
        SyncAction::PullKeepLocal => {
            vec!["dolt", "pull", "--remote", &remote, "--strategy", "ours"]
        }
        SyncAction::PullTakeRemote => {
            vec!["dolt", "pull", "--remote", &remote, "--strategy", "theirs"]
        }
    };
    match runner::run_bd(&args, &path).await {
        Ok(output) => Ok(match action {
            SyncAction::Sync => sync_result_from_output(0, &output_text(&output)),
            _ => SyncRunResult {
                outcome: SyncOutcome::Ok,
                conflicts: Vec::new(),
                message: last_line(&output_text(&output)),
            },
        }),
        Err(BdError::NonZeroExit {
            code,
            stdout,
            stderr,
        }) => match (action, code) {
            (SyncAction::Sync, 2..=4) => Ok(sync_result_from_output(code, &stdout)),
            (SyncAction::Pull, _) if is_conflict_message(&stderr) => Ok(SyncRunResult {
                outcome: SyncOutcome::Conflict,
                conflicts: Vec::new(),
                message: last_line(&stderr),
            }),
            _ => Err(BdError::NonZeroExit {
                code,
                stdout,
                stderr,
            }),
        },
        Err(e) => Err(e),
    }
}

/// What `bd bootstrap` would do for a workspace without a local
/// database (`bd bootstrap --dry-run --json`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetupPlan {
    /// bd's action name, e.g. `sync` (clone from the Dolt remote),
    /// `jsonl-import` (import `.beads/issues.jsonl`), `init` (empty)
    /// or another action bd adds later.
    pub action: String,
    /// bd's human-readable reason for that action.
    pub reason: String,
}

#[derive(Debug, Default, Deserialize)]
struct RawSetupPlan {
    #[serde(default)]
    action: String,
    #[serde(default)]
    reason: String,
}

/// `Some(plan)` when the workspace at `cwd` uses embedded storage but
/// has no local database yet (a fresh clone, a new machine); `None`
/// when it is ready. Reads files first and only asks bd for the plan
/// when the database is missing, so the common case costs nothing.
#[tauri::command]
pub async fn bd_setup_plan(cwd: String) -> BdResult<Option<SetupPlan>> {
    let path = PathBuf::from(&cwd);
    if !storage::embedded_database_missing(&path) {
        return Ok(None);
    }
    let output = runner::run_bd(&["bootstrap", "--dry-run", "--json"], &path).await?;
    let plan = setup_plan_from_output(&output_text(&output));
    // bd found a database after all (somewhere Collier does not look):
    // nothing to set up.
    Ok((plan.action != "none").then_some(plan))
}

/// Set up the local database with `bd bootstrap --yes`: clone from the
/// configured Dolt remote or git origin, restore a backup, import the
/// git-tracked JSONL, or create an empty database. Never deletes data.
#[tauri::command]
pub async fn bd_setup_run(cwd: String) -> BdResult<String> {
    let _guard = SYNC_LOCK.lock().await;
    let output = runner::run_bd(&["bootstrap", "--yes"], Path::new(&cwd)).await?;
    Ok(last_line(&output_text(&output)))
}

fn setup_plan_from_output(stdout: &str) -> SetupPlan {
    let raw: RawSetupPlan = serde_json::from_str::<serde_json::Value>(stdout)
        .ok()
        .map(|v| v.get("data").cloned().unwrap_or(v))
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();
    SetupPlan {
        action: raw.action,
        reason: raw.reason,
    }
}

fn output_text(output: &runner::BdOutput) -> String {
    match output {
        runner::BdOutput::Json { value } => value.to_string(),
        runner::BdOutput::Text { value } => value.clone(),
    }
}

fn last_line(text: &str) -> String {
    text.lines()
        .map(str::trim)
        .rfind(|l| !l.is_empty() && !l.starts_with("Warning:"))
        .unwrap_or("")
        .to_string()
}

fn is_conflict_message(stderr: &str) -> bool {
    stderr.to_ascii_lowercase().contains("conflict")
}

/// Map `bd sync --json` output and exit code to a [`SyncRunResult`].
/// The exit code is authoritative (bd documents 0/2/3/4); the JSON
/// only adds the conflicting tables and a message.
fn sync_result_from_output(code: i32, stdout: &str) -> SyncRunResult {
    let raw: RawSyncResult = serde_json::from_str::<serde_json::Value>(stdout)
        .ok()
        .map(|v| v.get("data").cloned().unwrap_or(v))
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();
    let outcome = match code {
        0 => SyncOutcome::Ok,
        2 => SyncOutcome::Conflict,
        3 => SyncOutcome::Busy,
        _ => SyncOutcome::Stuck,
    };
    SyncRunResult {
        outcome,
        conflicts: raw.conflicts.unwrap_or_default(),
        message: raw.error.unwrap_or(raw.status),
    }
}

fn remotes_from_raw(raw: Option<Vec<RawRemote>>) -> Vec<SyncRemote> {
    raw.unwrap_or_default()
        .into_iter()
        .map(|r| SyncRemote {
            kind: storage::classify_remote(&r.url),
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
                kind: RemoteKind::DoltServer,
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
    fn maps_captured_sync_results() {
        // Captured from bd 1.4.0 against a file:// remote.
        let ok = sync_result_from_output(
            0,
            r#"{"data":{"attempts":1,"pulled":true,"pushed":true,"rows_corrected":0,"status":"ok"},"schema_version":1}"#,
        );
        assert_eq!(ok.outcome, SyncOutcome::Ok);
        assert_eq!(ok.message, "ok");

        let conflict = sync_result_from_output(
            2,
            r#"{"attempts":1,"conflicts":["issues"],"pushed":false,"rows_corrected":0,"schema_version":1,"status":"conflict"}"#,
        );
        assert_eq!(conflict.outcome, SyncOutcome::Conflict);
        assert_eq!(conflict.conflicts, vec!["issues".to_string()]);

        assert_eq!(sync_result_from_output(3, "").outcome, SyncOutcome::Busy);
        assert_eq!(
            sync_result_from_output(4, "not json").outcome,
            SyncOutcome::Stuck
        );
    }

    #[test]
    fn parses_captured_setup_plan() {
        // Captured from bd 1.4.0 on a fresh clone without sync.remote.
        let plan = setup_plan_from_output(
            r#"{"action":"init","beads_dir":"/tmp/fresh/.beads","database":"Collier","has_existing":false,"reason":"No existing database, remote, or backup — will create fresh database","schema_version":1}"#,
        );
        assert_eq!(plan.action, "init");
        assert!(plan.reason.starts_with("No existing database"));
        let enveloped = setup_plan_from_output(
            r#"{"data":{"action":"sync","reason":"clone"},"schema_version":1}"#,
        );
        assert_eq!(enveloped.action, "sync");
    }

    #[test]
    fn pull_conflict_and_last_line() {
        assert!(is_conflict_message(
            "Error: merge origin/main: merge conflicts in issues require operator resolution"
        ));
        assert!(!is_conflict_message("Error: fetch failed"));
        assert_eq!(
            last_line("Warning: perms\nPulling from Dolt remote...\nPull complete.\n"),
            "Pull complete."
        );
    }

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

    // ------------------------------------------------------------------
    // Real bd against a file:// Dolt remote (Collier-7g9)
    // ------------------------------------------------------------------

    fn bd(dir: &Path, args: &[&str]) -> std::process::Output {
        std::process::Command::new("bd")
            .args(args)
            .current_dir(dir)
            .env_remove("BD_SYNC_REMOTE")
            .env("BD_NON_INTERACTIVE", "1")
            .output()
            .expect("run bd")
    }

    fn first_id(dir: &Path) -> String {
        let out = bd(dir, &["list", "--json"]);
        let value: serde_json::Value = serde_json::from_slice(&out.stdout).expect("list json");
        let list = value.get("data").unwrap_or(&value);
        list[0]["id"].as_str().expect("id").to_string()
    }

    fn title(dir: &Path, id: &str) -> String {
        let out = bd(dir, &["show", id, "--json"]);
        let value: serde_json::Value = serde_json::from_slice(&out.stdout).expect("show json");
        let issue = value.get("data").unwrap_or(&value);
        let issue = if issue.is_array() { &issue[0] } else { issue };
        issue["title"].as_str().expect("title").to_string()
    }

    /// Two embedded clones share a `file://` Dolt remote: push, sync,
    /// pull, a conflicting edit, and settling it with the remote's
    /// version, all through `bd_sync_run`. Ignored by default (needs
    /// `bd`, ~15 s); run with `cargo test sync_round_trip -- --ignored`.
    #[test]
    #[ignore = "needs bd on PATH; see docs/developer/testing.md"]
    fn sync_round_trip_over_a_file_remote() {
        if which::which("bd").is_err() {
            eprintln!("SKIP: bd not on PATH");
            return;
        }
        let tmp = tempfile::tempdir().expect("tempdir");
        let remote_url = format!("file://{}", tmp.path().join("remote").display());
        std::fs::create_dir_all(tmp.path().join("remote")).expect("mkdir");
        let init = |name: &str, extra: &[&str]| {
            let dir = tmp.path().join(name);
            std::fs::create_dir_all(&dir).expect("mkdir");
            std::process::Command::new("git")
                .args(["init", "-q"])
                .current_dir(&dir)
                .status()
                .expect("git init");
            let mut args = vec!["init", "-p", "rt", "--skip-hooks", "--skip-agents", "-q"];
            args.extend_from_slice(extra);
            assert!(bd(&dir, &args).status.success(), "bd init {name}");
            dir
        };
        let rt = tokio::runtime::Runtime::new().expect("runtime");
        let run = |dir: &Path, action: SyncAction| {
            rt.block_on(bd_sync_run(
                dir.display().to_string(),
                action,
                "origin".to_string(),
            ))
        };

        let a = init("a", &[]);
        assert!(bd(&a, &["create", "shared"]).status.success());
        assert!(bd(&a, &["dolt", "remote", "add", "origin", &remote_url])
            .status
            .success());
        // An empty remote has no branch to pull: plain sync fails, push works.
        assert!(run(&a, SyncAction::Sync).is_err());
        assert_eq!(
            run(&a, SyncAction::Push).expect("push").outcome,
            SyncOutcome::Ok
        );
        assert_eq!(
            run(&a, SyncAction::Sync).expect("sync").outcome,
            SyncOutcome::Ok
        );

        let b = init("b", &["--remote", &remote_url]);
        let id = first_id(&b);
        assert_eq!(id, first_id(&a));

        // A change on a reaches b by pull.
        assert!(bd(&a, &["update", &id, "--title", "from a"])
            .status
            .success());
        assert_eq!(
            run(&a, SyncAction::Sync).expect("sync a").outcome,
            SyncOutcome::Ok
        );
        assert_eq!(
            run(&b, SyncAction::Pull).expect("pull b").outcome,
            SyncOutcome::Ok
        );
        assert_eq!(title(&b, &id), "from a");

        // Conflicting edits: b's sync halts, then takes a's version.
        assert!(bd(&a, &["update", &id, "--title", "a wins"])
            .status
            .success());
        assert_eq!(
            run(&a, SyncAction::Sync).expect("sync a").outcome,
            SyncOutcome::Ok
        );
        assert!(bd(&b, &["update", &id, "--title", "b loses"])
            .status
            .success());
        // bd's pull settles some of these itself (last write wins on
        // issue cells); whatever it cannot settle must halt as a
        // conflict that taking the remote version resolves.
        let outcome = run(&b, SyncAction::Sync).expect("sync b");
        if outcome.outcome == SyncOutcome::Conflict {
            assert_eq!(outcome.conflicts, vec!["issues".to_string()]);
            assert_eq!(
                run(&b, SyncAction::PullTakeRemote)
                    .expect("take remote")
                    .outcome,
                SyncOutcome::Ok
            );
            assert_eq!(title(&b, &id), "a wins");
            assert_eq!(
                run(&b, SyncAction::Sync).expect("sync b").outcome,
                SyncOutcome::Ok
            );
        } else {
            assert_eq!(outcome.outcome, SyncOutcome::Ok);
        }
        // Either way both clones converge.
        assert_eq!(
            run(&a, SyncAction::Pull).expect("pull a").outcome,
            SyncOutcome::Ok
        );
        assert_eq!(title(&a, &id), title(&b, &id));

        // Classification sees the file remote.
        let remotes = rt
            .block_on(bd_sync_remotes(b.display().to_string()))
            .expect("remotes");
        assert_eq!(remotes[0].kind, RemoteKind::LocalFolder);
    }
}
