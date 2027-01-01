//! `bd ready` and `bd blocked` commands.
//!
//! With an active watcher both views come from its snapshot
//! ([`ready_model`], Tempo-02 package 2), without a bd process. The
//! first time per workspace and app session the snapshot's answer is
//! checked against bd's: equal, the snapshot answers from then on;
//! different, bd answers for the rest of the session and the
//! diagnostics window counts a `ready-model-mismatch`. Without a
//! watcher, or for what the snapshot cannot decide
//! ([`ready_model::unsupported`]), bd answers as before: `bd ready
//! --json` and `bd blocked --json` (the latter combined with the issue
//! list; see `bd_blocked` for why). Issue reads go through the Beads
//! adapter ([`crate::beads::adapter`]).

use crate::beads::watcher::WatcherState;
use crate::beads::{
    adapter, ready_model, runner, BdResult, Issue, IssueRow, ISSUE_STATUS_BLOCKED,
    ISSUE_STATUS_CLOSED,
};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};

/// Which view a check is about.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum View {
    Ready,
    Blocked,
}

/// Whether the snapshot's answer matched bd's in this session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Trust {
    /// Matched: the snapshot answers.
    Model,
    /// Differed: bd answers until the app restarts.
    Bd,
}

static TRUST: LazyLock<Mutex<HashMap<(String, View), Trust>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn trust(cwd: &str, view: View) -> Option<Trust> {
    TRUST.lock().ok()?.get(&(cwd.to_owned(), view)).copied()
}

/// Record the first comparison of `view` in `cwd`. Ids only go to the
/// log as counts, never as text.
fn settle(cwd: &str, view: View, model: &[String], bd: &[String]) {
    let matched = model == bd;
    let verdict = if matched { Trust::Model } else { Trust::Bd };
    if let Ok(mut map) = TRUST.lock() {
        map.insert((cwd.to_owned(), view), verdict);
    }
    if matched {
        crate::beads::stats::record_watcher_event("ready-model-match");
    } else {
        crate::beads::stats::record_watcher_event("ready-model-mismatch");
        log::warn!(
            "{view:?} from the snapshot differs from bd ({} vs {} issues); bd answers for this session",
            model.len(),
            bd.len()
        );
    }
}

/// The snapshot rows of `cwd` if the model may decide on them.
async fn model_rows(
    state: &WatcherState,
    cwd: &str,
) -> Option<Arc<crate::beads::watch_batch::Snapshot>> {
    let snapshot = state.current(cwd).await?;
    match ready_model::unsupported(snapshot.rows()) {
        None => Some(snapshot),
        Some(reason) => {
            log::debug!("ready/blocked from bd: {reason}");
            None
        }
    }
}

/// `bd ready --limit 0` from bd itself.
async fn ready_via_bd(cwd: &str) -> BdResult<Vec<IssueRow>> {
    // `--limit 0`: bd ready caps at 100 by default (Collier-328).
    let path = PathBuf::from(cwd);
    let issues = adapter::source_for(&path)
        .issues(&path, &["ready", "--limit", "0", "--json"])
        .await?;
    Ok(issues.into_iter().map(Issue::into_row).collect())
}

fn row_ids(rows: &[IssueRow]) -> Vec<String> {
    rows.iter().map(|row| row.id.clone()).collect()
}

/// The ready issues of `cwd` (`bd ready --limit 0`). With an active
/// watcher they come from its snapshot once the snapshot's answer has
/// matched bd's in this session; otherwise bd answers.
#[tauri::command]
pub async fn bd_ready(
    state: tauri::State<'_, WatcherState>,
    cwd: String,
) -> BdResult<Vec<IssueRow>> {
    ready_for(&state, &cwd).await
}

/// [`bd_ready`] for callers inside Rust (the MCP server): the same
/// guards, so a case the snapshot model cannot decide goes to bd.
pub(crate) async fn ready_for(state: &WatcherState, cwd: &str) -> BdResult<Vec<IssueRow>> {
    let cwd = cwd.to_owned();
    let Some(snapshot) = model_rows(state, &cwd).await else {
        return ready_via_bd(&cwd).await;
    };
    match trust(&cwd, View::Ready) {
        Some(Trust::Bd) => ready_via_bd(&cwd).await,
        Some(Trust::Model) => Ok(ready_model::ready_rows(snapshot.rows(), chrono::Utc::now())),
        None => {
            let from_bd = ready_via_bd(&cwd).await?;
            let model = ready_model::ready_rows(snapshot.rows(), chrono::Utc::now());
            settle(&cwd, View::Ready, &row_ids(&model), &row_ids(&from_bd));
            Ok(from_bd)
        }
    }
}

/// Every not-closed issue that is blocked, once each, in bd's list
/// order (Collier-9zi). Two different things make an issue blocked:
///
/// - its status is `blocked` (set by hand, `bd update --status
///   blocked`): `bd blocked` does not report these;
/// - an open `blocks` dependency: exactly the set `bd blocked`
///   reports. bd is the reference here, not `dependency_count`,
///   which also counts blockers that are already closed (an issue
///   whose last blocker closed is ready, not blocked). Parent-child
///   and `related` links never block.
///
/// The rows come from `bd list`, not from `bd blocked`, because
/// `bd blocked --json` omits `dependency_count` / `dependent_count`
/// and the rows' dependency badges need them. Both reads must
/// succeed: an error is reported, never an empty list.
///
/// **Native-02 B2:** with an active watcher the rows are its
/// snapshot's (current as of this call), so only the small
/// `bd blocked` runs. Without one, [`blocked_via_bd`] reads both.
///
/// **Tempo-02 package 2:** once the snapshot's blocked set has matched
/// `bd blocked` in this session, it answers without any bd process.
#[tauri::command]
pub async fn bd_blocked(
    state: tauri::State<'_, WatcherState>,
    cwd: String,
) -> BdResult<Vec<IssueRow>> {
    let Some(snapshot) = model_rows(&state, &cwd).await else {
        return match state.current(&cwd).await {
            Some(snapshot) => {
                let rows = snapshot.rows().iter().map(|issue| &**issue);
                blocked_among(rows, Path::new(&cwd)).await
            }
            None => blocked_via_bd(cwd).await,
        };
    };
    let rows = || snapshot.rows().iter().map(|issue| &**issue);
    match trust(&cwd, View::Blocked) {
        Some(Trust::Bd) => blocked_among(rows(), Path::new(&cwd)).await,
        Some(Trust::Model) => {
            let model = ready_model::blocked_ids(snapshot.rows());
            Ok(blocked_rows_from(rows(), &model))
        }
        None => {
            let from_bd = runner::run_bd_envelope::<Option<Vec<BlockedRow>>>(
                &["blocked", "--json"],
                Path::new(&cwd),
            )
            .await?
            .unwrap_or_default();
            let mut bd_ids: Vec<String> = from_bd.iter().map(|row| row.id.clone()).collect();
            bd_ids.sort();
            bd_ids.dedup();
            let mut model: Vec<String> = ready_model::blocked_ids(snapshot.rows())
                .into_iter()
                .collect();
            model.sort();
            settle(&cwd, View::Blocked, &model, &bd_ids);
            Ok(blocked_rows(rows(), &from_bd))
        }
    }
}

/// [`bd_blocked`] with both reads from bd.
pub async fn blocked_via_bd(cwd: String) -> BdResult<Vec<IssueRow>> {
    let path = PathBuf::from(&cwd);
    let source = adapter::source_for(&path);
    let (issues, blocked) = tokio::try_join!(
        source.issues(&path, &["list", "--limit", "0", "--json"]),
        runner::run_bd_envelope::<Option<Vec<BlockedRow>>>(&["blocked", "--json"], &path),
    )?;
    Ok(blocked_rows(issues.iter(), &blocked.unwrap_or_default()))
}

/// The blocked issues among `issues` (every issue of the workspace,
/// closed ones included: they never count), asking bd only for the
/// dependency-blocked ids.
pub async fn blocked_among<'a>(
    issues: impl Iterator<Item = &'a Issue>,
    path: &Path,
) -> BdResult<Vec<IssueRow>> {
    let blocked =
        runner::run_bd_envelope::<Option<Vec<BlockedRow>>>(&["blocked", "--json"], path).await?;
    Ok(blocked_rows(issues, &blocked.unwrap_or_default()))
}

/// The blocked issues among `issues`, once each, in their order.
fn blocked_rows<'a>(
    issues: impl Iterator<Item = &'a Issue>,
    blocked: &[BlockedRow],
) -> Vec<IssueRow> {
    let ids: HashSet<String> = blocked.iter().map(|row| row.id.clone()).collect();
    blocked_rows_from(issues, &ids)
}

/// [`blocked_rows`] with the dependency-blocked ids as a set.
fn blocked_rows_from<'a>(
    issues: impl Iterator<Item = &'a Issue>,
    dependency_blocked: &HashSet<String>,
) -> Vec<IssueRow> {
    let ids: HashSet<&str> = dependency_blocked.iter().map(String::as_str).collect();
    let mut seen: HashSet<&str> = HashSet::new();
    issues
        .filter(|issue| blockade(issue, &ids).is_some())
        .filter(|issue| seen.insert(issue.id.as_str()))
        .map(Issue::row)
        .collect()
}

/// One row of `bd blocked --json`; only the id is used.
#[derive(Debug, Deserialize)]
pub(crate) struct BlockedRow {
    pub id: String,
}

/// Why an issue counts as blocked; see [`bd_blocked`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Blockade {
    /// Status `blocked`, set by hand.
    Status,
    /// An open blocker, per `bd blocked`.
    Dependency,
    /// Both at once (still one issue).
    Both,
}

/// The blockade of `issue`, given the ids `bd blocked` reported.
pub fn blockade(issue: &Issue, dependency_blocked: &HashSet<&str>) -> Option<Blockade> {
    if issue.status == ISSUE_STATUS_CLOSED {
        return None;
    }
    let by_status = issue.status == ISSUE_STATUS_BLOCKED;
    let by_dependency = dependency_blocked.contains(issue.id.as_str());
    match (by_status, by_dependency) {
        (true, true) => Some(Blockade::Both),
        (true, false) => Some(Blockade::Status),
        (false, true) => Some(Blockade::Dependency),
        (false, false) => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::beads::test_fixture::{sample_issues_envelope, SampleIssue};

    // ponytail: unit test with a mocked run_bd would require a test harness.
    // Integration tests against real `bd` would follow the skip_if_no_bd pattern
    // used in runner.rs. For now, the contract is verified by the frontend
    // integration tests (ReadyView.test.tsx / BlockedView.test.tsx). The
    // envelope::extract_issues helper itself is tested in beads/envelope.rs.

    fn issue(id: &str, status: &str, dependency_count: u32) -> Issue {
        let envelope = sample_issues_envelope(&[SampleIssue {
            status: status.into(),
            dependency_count,
            ..SampleIssue::new(id, id)
        }]);
        adapter::parse_issues(envelope)
            .expect("should parse")
            .remove(0)
    }

    fn rows(ids: &[&str]) -> Vec<BlockedRow> {
        ids.iter()
            .map(|id| BlockedRow { id: (*id).into() })
            .collect()
    }

    /// The matrix bd 1.4.0 produced for a real workspace: an open
    /// blocker blocks, a closed one doesn't (although
    /// `dependency_count` still counts it), parent-child and related
    /// links don't, a manual `blocked` status does, a custom status
    /// doesn't (Collier-9zi).
    #[test]
    fn blocked_set_follows_bd_not_dependency_count() {
        let issues = [
            issue("open-blocker", "open", 0),
            issue("blocked-by-open", "open", 1),
            issue("blocked-by-closed", "open", 1),
            issue("child", "open", 0),
            issue("related", "open", 0),
            issue("manual", "blocked", 0),
            issue("custom", "review", 0),
            issue("closed-manual", "closed", 1),
        ];
        // `bd blocked --json` reported only the open-blocker case.
        let kept = blocked_rows(issues.iter(), &rows(&["blocked-by-open"]));
        let ids: Vec<&str> = kept.iter().map(|i| i.id.as_str()).collect();
        assert_eq!(ids, vec!["blocked-by-open", "manual"]);
    }

    /// A manual blockade and a dependency blockade on the same issue
    /// count once; a duplicate row from bd doesn't double it either.
    #[test]
    fn status_and_dependency_blockade_count_once() {
        let issues = [issue("both", "blocked", 1), issue("both", "blocked", 1)];
        let kept = blocked_rows(issues.iter(), &rows(&["both", "both"]));
        assert_eq!(kept.len(), 1);
        let ids: HashSet<&str> = ["both"].into_iter().collect();
        assert_eq!(kept[0].id, "both");
        assert_eq!(blockade(&issues[0], &ids), Some(Blockade::Both));
    }

    /// Closing the last blocker makes the issue disappear from the
    /// blocked set (bd stops reporting it).
    #[test]
    fn closing_the_last_blocker_unblocks() {
        let before = blocked_rows([issue("x", "open", 1)].iter(), &rows(&["x"]));
        assert_eq!(before.len(), 1);
        let after = blocked_rows([issue("x", "open", 1)].iter(), &rows(&[]));
        assert!(after.is_empty());
    }
}
