//! `bd ready` and `bd blocked` commands.
//!
//! These are thin wrappers over `runner::run_bd_issues` that invoke
//! `bd ready --json` and `bd blocked --json` (the latter delegating to
//! `bd list --json` + a post-filter; see `bd_blocked` for why).
//! `run_bd_issues` folds the shared `run_bd` + `BdOutput` match +
//! `envelope::extract_issues` pipeline so each command body stays one
//! or two lines.

use crate::beads::{runner, BdResult, Issue, IssueRow, ISSUE_STATUS_BLOCKED, ISSUE_STATUS_CLOSED};
use serde::Deserialize;
use std::collections::HashSet;
use std::path::{Path, PathBuf};

/// Run `bd ready --json` in `cwd` and return the list of ready issues.
#[tauri::command]
pub async fn bd_ready(cwd: String) -> BdResult<Vec<IssueRow>> {
    // `--limit 0`: bd ready caps at 100 by default (Collier-328).
    let issues =
        runner::run_bd_issues(&["ready", "--limit", "0", "--json"], &PathBuf::from(&cwd)).await?;
    Ok(issues.into_iter().map(Issue::into_row).collect())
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
#[tauri::command]
pub async fn bd_blocked(
    state: tauri::State<'_, crate::beads::watcher::WatcherState>,
    cwd: String,
) -> BdResult<Vec<IssueRow>> {
    match state.current(&cwd).await {
        Some(snapshot) => {
            let rows = snapshot.rows().iter().map(|issue| &**issue);
            blocked_among(rows, Path::new(&cwd)).await
        }
        None => blocked_via_bd(cwd).await,
    }
}

/// [`bd_blocked`] with both reads from bd.
pub async fn blocked_via_bd(cwd: String) -> BdResult<Vec<IssueRow>> {
    let path = PathBuf::from(&cwd);
    let (issues, blocked) = tokio::try_join!(
        runner::run_bd_issues(&["list", "--limit", "0", "--json"], &path),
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
    let ids: HashSet<&str> = blocked.iter().map(|row| row.id.as_str()).collect();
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
    use crate::beads::envelope;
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
        envelope::extract_issues(envelope)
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
