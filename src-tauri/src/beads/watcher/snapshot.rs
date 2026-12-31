//! Baseline and diff of full issue reads. Pure: no file system,
//! no Tauri, no bd (Collier-Native-01 F01).

use std::sync::{Arc, Mutex};

use crate::beads::{watch_batch, Issue};

/// One entry in the diff result computed by [`diff_snapshot`]
/// against the baseline (the previous full `bd list --all` read).
#[derive(Debug, Clone, PartialEq)]
pub enum IssueChange {
    /// ID present in the new read but not in the baseline.
    Created(Issue),
    /// ID present in both, but the parsed `Issue` changed.
    Updated(Issue),
    /// ID present in the baseline but absent from the new read.
    Deleted(Issue),
}

/// The watcher's confirmed state of the active repo: the last
/// [`watch_batch::Snapshot`] (session, revision and every issue, as
/// shared immutable rows). Cloned cheaply; readers take the current
/// `Arc` and work outside the lock.
#[derive(Debug, Clone)]
pub struct WatcherSnapshot {
    session: u32,
    inner: Arc<Mutex<Option<Arc<watch_batch::Snapshot>>>>,
}

impl WatcherSnapshot {
    /// An empty baseline for a new watcher session.
    pub fn new() -> Self {
        Self {
            session: watch_batch::next_session(),
            inner: Arc::new(Mutex::new(None)),
        }
    }

    /// Whether a read established the baseline (an empty list counts).
    pub fn is_seeded(&self) -> bool {
        self.current().is_some()
    }

    /// The current confirmed snapshot, if any.
    pub fn current(&self) -> Option<Arc<watch_batch::Snapshot>> {
        self.inner.lock().ok().and_then(|g| g.clone())
    }

    /// The session id of this watcher.
    #[allow(dead_code)]
    pub fn session(&self) -> u32 {
        self.session
    }

    /// Fold one successful read into the baseline; returns what to
    /// send. Callers serialize folds ([`Refresher`]).
    pub fn fold(
        &self,
        repo_path: &str,
        issues: Vec<Issue>,
        store_write: bool,
    ) -> watch_batch::Folded {
        let previous = self.current();
        let folded = watch_batch::fold(
            previous.as_ref(),
            self.session,
            repo_path,
            issues,
            store_write,
        );
        if let Ok(mut g) = self.inner.lock() {
            *g = Some(Arc::clone(&folded.snapshot));
        }
        folded
    }

    /// Move the baseline to its next revision without a read, for a
    /// batch that only changes the view. `None` before the first read.
    pub fn advance(&self) -> Option<Arc<watch_batch::Snapshot>> {
        let mut guard = self.inner.lock().ok()?;
        let next = Arc::new(guard.as_ref()?.advanced());
        *guard = Some(Arc::clone(&next));
        Some(next)
    }

    /// Number of issues currently in the baseline.
    #[allow(dead_code)]
    pub fn len(&self) -> usize {
        self.current().map_or(0, |s| s.len())
    }

    /// True when the baseline holds no issue.
    #[allow(dead_code)]
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

impl Default for WatcherSnapshot {
    fn default() -> Self {
        Self::new()
    }
}

/// Compute the per-issue diff between `baseline` and a fresh read,
/// and fold the read into it. The first call seeds the baseline and
/// returns nothing. Kept for the reference run and the diff tests;
/// the watcher itself sends [`watch_batch::WatcherBatch`]es.
pub fn diff_snapshot(baseline: &WatcherSnapshot, new_issues: &[Issue]) -> Vec<IssueChange> {
    let previous = baseline.current();
    baseline.fold("", new_issues.to_vec(), false);
    let Some(prev) = previous else {
        return Vec::new();
    };
    let mut changes = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for issue in new_issues {
        if !seen.insert(issue.id.as_str()) {
            continue;
        }
        match prev.get(&issue.id) {
            None => changes.push(IssueChange::Created(issue.clone())),
            Some(old) if **old != *issue => changes.push(IssueChange::Updated(issue.clone())),
            Some(_) => {}
        }
    }
    for old in prev.rows() {
        if !seen.contains(old.id.as_str()) {
            changes.push(IssueChange::Deleted((**old).clone()));
        }
    }
    changes
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::beads::{IssueStatus, ISSUE_STATUS_CLOSED, ISSUE_STATUS_OPEN};

    fn make_issue(id: &str, title: &str, status: IssueStatus) -> Issue {
        // Thin wrapper over `Issue::test_default` so the
        // watcher-test call sites stay readable (`make_issue(...)`
        // is shorter at 20+ call sites than `Issue::test_default(...)`)
        // — see `beads::types::Issue::test_default` for the canonical
        // 18-field defaults.
        Issue::test_default(id, title, status)
    }

    #[test]
    fn diff_first_call_seeds_baseline_without_emitting_changes() {
        let baseline = WatcherSnapshot::new();
        let issues = vec![
            make_issue("beads-1", "First", ISSUE_STATUS_OPEN.to_string()),
            make_issue("beads-2", "Second", ISSUE_STATUS_CLOSED.to_string()),
        ];
        let changes = diff_snapshot(&baseline, &issues);
        assert!(
            changes.is_empty(),
            "first call must not emit per-issue changes (the baseline is freshly seeded), got: {changes:?}"
        );
        assert_eq!(baseline.len(), 2);
        assert!(baseline.is_seeded());
    }

    #[test]
    fn diff_second_call_with_no_changes_is_idempotent() {
        let baseline = WatcherSnapshot::new();
        let issues = vec![make_issue("beads-1", "Same", ISSUE_STATUS_OPEN.to_string())];
        let _ = diff_snapshot(&baseline, &issues);
        let changes = diff_snapshot(&baseline, &issues);
        assert!(
            changes.is_empty(),
            "second identical call must not emit anything (no spurious updates), got: {changes:?}"
        );
    }

    #[test]
    fn diff_emits_created_for_new_id() {
        let baseline = WatcherSnapshot::new();
        let _ = diff_snapshot(
            &baseline,
            &[make_issue(
                "beads-1",
                "Existing",
                ISSUE_STATUS_OPEN.to_string(),
            )],
        );
        let changes = diff_snapshot(
            &baseline,
            &[
                make_issue("beads-1", "Existing", ISSUE_STATUS_OPEN.to_string()),
                make_issue("beads-2", "Brand new", ISSUE_STATUS_OPEN.to_string()),
            ],
        );
        assert_eq!(changes.len(), 1, "exactly one Created expected");
        match &changes[0] {
            IssueChange::Created(issue) => assert_eq!(issue.id, "beads-2"),
            other => panic!("expected Created, got {other:?}"),
        }
    }

    #[test]
    fn diff_emits_updated_when_status_changes() {
        let baseline = WatcherSnapshot::new();
        let _ = diff_snapshot(
            &baseline,
            &[make_issue(
                "beads-1",
                "Flip me",
                ISSUE_STATUS_OPEN.to_string(),
            )],
        );
        let changes = diff_snapshot(
            &baseline,
            &[make_issue(
                "beads-1",
                "Flip me",
                ISSUE_STATUS_CLOSED.to_string(),
            )],
        );
        assert_eq!(changes.len(), 1, "exactly one Updated expected");
        match &changes[0] {
            IssueChange::Updated(issue) => {
                assert_eq!(issue.id, "beads-1");
                assert_eq!(issue.status, ISSUE_STATUS_CLOSED.to_string());
            }
            other => panic!("expected Updated, got {other:?}"),
        }
    }

    #[test]
    fn diff_emits_updated_when_title_changes() {
        // Same status, different title — the React side still
        // wants to patch the row, so the diff must surface it.
        let baseline = WatcherSnapshot::new();
        let _ = diff_snapshot(
            &baseline,
            &[make_issue(
                "beads-1",
                "old title",
                ISSUE_STATUS_OPEN.to_string(),
            )],
        );
        let changes = diff_snapshot(
            &baseline,
            &[make_issue(
                "beads-1",
                "new title",
                ISSUE_STATUS_OPEN.to_string(),
            )],
        );
        assert_eq!(changes.len(), 1);
        match &changes[0] {
            IssueChange::Updated(issue) => assert_eq!(issue.title, "new title"),
            other => panic!("expected Updated, got {other:?}"),
        }
    }

    #[test]
    fn diff_emits_deleted_when_id_vanishes() {
        let baseline = WatcherSnapshot::new();
        let _ = diff_snapshot(
            &baseline,
            &[
                make_issue("beads-1", "Keep", ISSUE_STATUS_OPEN.to_string()),
                make_issue("beads-2", "Delete me", ISSUE_STATUS_OPEN.to_string()),
            ],
        );
        let changes = diff_snapshot(
            &baseline,
            &[make_issue("beads-1", "Keep", ISSUE_STATUS_OPEN.to_string())],
        );
        assert_eq!(changes.len(), 1, "exactly one Deleted expected");
        match &changes[0] {
            IssueChange::Deleted(issue) => assert_eq!(issue.id, "beads-2"),
            other => panic!("expected Deleted, got {other:?}"),
        }
    }

    #[test]
    fn diff_emits_all_three_kinds_in_one_pass() {
        // Combined: one created, one updated, one deleted.
        let baseline = WatcherSnapshot::new();
        let _ = diff_snapshot(
            &baseline,
            &[
                make_issue("beads-1", "Stays the same", ISSUE_STATUS_OPEN.to_string()),
                make_issue("beads-2", "Will change", ISSUE_STATUS_OPEN.to_string()),
                make_issue("beads-3", "Will be deleted", ISSUE_STATUS_OPEN.to_string()),
            ],
        );
        let changes = diff_snapshot(
            &baseline,
            &[
                make_issue("beads-1", "Stays the same", ISSUE_STATUS_OPEN.to_string()),
                make_issue("beads-2", "Did change", ISSUE_STATUS_CLOSED.to_string()),
                make_issue("beads-4", "Brand new", ISSUE_STATUS_OPEN.to_string()),
            ],
        );
        assert_eq!(
            changes.len(),
            3,
            "expected 1 created + 1 updated + 1 deleted, got {changes:?}"
        );

        let created = changes
            .iter()
            .filter(|c| matches!(c, IssueChange::Created(_)))
            .count();
        let updated = changes
            .iter()
            .filter(|c| matches!(c, IssueChange::Updated(_)))
            .count();
        let deleted = changes
            .iter()
            .filter(|c| matches!(c, IssueChange::Deleted(_)))
            .count();
        assert_eq!(created, 1, "1 created expected");
        assert_eq!(updated, 1, "1 updated expected");
        assert_eq!(deleted, 1, "1 deleted expected");
    }

    #[test]
    fn diff_updates_baseline_after_emit() {
        // After a diff that emits a Created, the baseline must
        // contain the new issue so a third diff doesn't re-emit it
        // as a Created again.
        let baseline = WatcherSnapshot::new();
        let _ = diff_snapshot(
            &baseline,
            &[make_issue("beads-1", "old", ISSUE_STATUS_OPEN.to_string())],
        );
        let first_changes = diff_snapshot(
            &baseline,
            &[
                make_issue("beads-1", "old", ISSUE_STATUS_OPEN.to_string()),
                make_issue("beads-2", "new", ISSUE_STATUS_OPEN.to_string()),
            ],
        );
        assert_eq!(first_changes.len(), 1);
        let second_changes = diff_snapshot(
            &baseline,
            &[
                make_issue("beads-1", "old", ISSUE_STATUS_OPEN.to_string()),
                make_issue("beads-2", "new", ISSUE_STATUS_OPEN.to_string()),
            ],
        );
        assert!(
            second_changes.is_empty(),
            "third diff with identical input must be idempotent, got {second_changes:?}"
        );
    }

    #[test]
    fn diff_empty_baseline_with_empty_read_seeds_with_zero() {
        // Empty JSONL on first read: baseline is seeded with
        // nothing, no changes emitted, is_seeded() flips true.
        let baseline = WatcherSnapshot::new();
        let changes = diff_snapshot(&baseline, &[]);
        assert!(changes.is_empty());
        assert!(baseline.is_seeded());
        assert_eq!(baseline.len(), 0);
    }
}
