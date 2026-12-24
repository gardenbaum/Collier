//! The watcher's snapshot, its diff and the one batch per
//! reconciliation that the frontend applies (Native-01 B01–B03, B06).
//!
//! Pure logic: no file system, no Tauri, no bd. The watcher feeds it
//! full reads; it answers with the next [`Snapshot`] and, when
//! anything changed, a [`WatcherBatch`].
//!
//! - **Session and revision (B01).** Every attach gets a new session
//!   id (unique for the app's lifetime, so A → B → A never repeats
//!   one). Every batch a session sends carries the next revision.
//!   A failed read changes nothing, so the confirmed revision only
//!   ever moves with data the frontend received. The frontend drops
//!   batches of old sessions and revisions it already applied, and
//!   asks for a baseline when it sees a gap.
//! - **One batch (B02).** All created, updated and deleted issues of
//!   one read travel together. Deletions carry only ids. A batch
//!   that would carry more than [`MAX_DELTA_ROWS`] rows, or most of
//!   the workspace, is sent as a baseline instead.
//! - **Activity (B03).** Rust compares the old and new version of
//!   each issue and sends compact field changes; the UI only
//!   translates and groups them. A baseline never produces activity.
//! - **Categories (B06).** What kind of data changed, so the UI
//!   reloads only the views that show it.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;

use serde::Serialize;
use specta::Type;

use crate::beads::facets::{FacetCounts, Facets};
use crate::beads::{Issue, IssuePriority, IssueRow};

/// Upper bound for rows in a delta batch; beyond it a baseline is
/// cheaper for both sides than patching row by row.
pub const MAX_DELTA_ROWS: usize = 2_000;

static NEXT_SESSION: AtomicU32 = AtomicU32::new(1);

/// A new watcher session id, never reused while the app runs.
pub fn next_session() -> u32 {
    NEXT_SESSION.fetch_add(1, Ordering::SeqCst)
}

/// One confirmed state of a workspace: every issue of the last
/// successful read, in bd's order, shared immutably.
#[derive(Debug, Clone)]
pub struct Snapshot {
    pub session: u32,
    pub revision: u32,
    rows: Vec<Arc<Issue>>,
    index: HashMap<String, usize>,
    /// Label, assignee and status counts of `rows` (E05), kept
    /// incrementally from one revision to the next.
    facets: FacetCounts,
}

impl Snapshot {
    /// A snapshot whose facets are counted in full (baselines).
    fn new(session: u32, revision: u32, rows: Vec<Arc<Issue>>) -> Self {
        let facets = FacetCounts::of(rows.iter().map(|issue| &**issue));
        Self::with_facets(session, revision, rows, facets)
    }

    fn with_facets(
        session: u32,
        revision: u32,
        rows: Vec<Arc<Issue>>,
        facets: FacetCounts,
    ) -> Self {
        let index = rows
            .iter()
            .enumerate()
            .map(|(i, issue)| (issue.id.clone(), i))
            .collect();
        Self {
            session,
            revision,
            rows,
            index,
            facets,
        }
    }

    pub fn facets(&self) -> &FacetCounts {
        &self.facets
    }

    /// The issues in bd's order.
    pub fn rows(&self) -> &[Arc<Issue>] {
        &self.rows
    }

    pub fn get(&self, id: &str) -> Option<&Arc<Issue>> {
        self.index.get(id).map(|&i| &self.rows[i])
    }

    pub fn len(&self) -> usize {
        self.rows.len()
    }

    #[allow(dead_code)]
    pub fn is_empty(&self) -> bool {
        self.rows.is_empty()
    }

    /// The list rows sent to the UI ([`Issue::row`], E04).
    /// The whole issue `id` as the full list read gave it: long
    /// texts and dependencies included (a row has neither).
    pub fn detail(&self, id: &str) -> Option<Issue> {
        self.get(id).map(|issue| (**issue).clone())
    }

    /// The list rows ([`Issue::row`]) in bd's order.
    pub fn owned_rows(&self) -> Vec<IssueRow> {
        self.rows.iter().map(|issue| issue.row()).collect()
    }
}

/// When the stages behind a batch happened, in milliseconds since the
/// Unix epoch (Native-02 I1). The frontend adds its own stages
/// (received, written, on screen), so one change can be followed from
/// the signal to the row.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BatchTiming {
    /// The read was asked for: a file signal, the server poll, or a
    /// caller (start, focus, an edit's confirmation).
    pub requested_at: u64,
    /// bd was started.
    pub read_started_at: u64,
    /// bd answered and the answer is parsed.
    pub read_finished_at: u64,
    /// The diff is done and the batch leaves Rust.
    pub sent_at: u64,
}

/// Whether a batch replaces the frontend's list or patches it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum BatchKind {
    /// `upserts` is the whole workspace; replace the list with it.
    Baseline,
    /// `upserts` and `deleted` patch the list.
    Delta,
    /// The store took a write the list doesn't show (comments, gates,
    /// labels of hidden issues); no rows.
    Store,
}

/// What kind of data a batch touched (B06). A baseline sets every
/// flag: the UI can't know what it replaced.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ChangeCategories {
    /// Issue rows were created, changed or deleted.
    pub rows: bool,
    /// Something ready/blocked, the graph or dependency lists show:
    /// status, dependencies, parent, or an issue appeared/vanished.
    pub dependencies: bool,
    /// Labels changed.
    pub labels: bool,
    /// Comment counts changed.
    pub comments: bool,
    /// A write the issue list doesn't show (gates, comment edits,
    /// anything unknown): reload what isn't derived from the list.
    pub store: bool,
}

impl ChangeCategories {
    fn everything() -> Self {
        Self {
            rows: true,
            dependencies: true,
            labels: true,
            comments: true,
            store: true,
        }
    }
}

/// A field the activity feed shows as before → after.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ScalarField {
    Status,
    Priority,
    Assignee,
    Title,
    IssueType,
    Parent,
}

/// A long text field, reported only as "changed".
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum DetailField {
    Description,
    Notes,
    Design,
    AcceptanceCriteria,
}

/// One visible difference between two versions of an issue; the same
/// shape `src/lib/activity.ts` groups and renders.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(untagged)]
pub enum ActivityChange {
    Scalar {
        field: ScalarField,
        from: Option<String>,
        to: Option<String>,
    },
    Labels {
        field: LabelsTag,
        added: Vec<String>,
        removed: Vec<String>,
    },
    Details {
        field: DetailsTag,
        names: Vec<DetailField>,
    },
}

/// The `field: "labels"` tag of [`ActivityChange::Labels`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum LabelsTag {
    Labels,
}

/// The `field: "details"` tag of [`ActivityChange::Details`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum DetailsTag {
    Details,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ActivityKind {
    Created,
    Updated,
    Deleted,
}

/// One activity entry of a batch. `title` of a deletion is the title
/// the issue had before it vanished. There is no actor: bd's list
/// output doesn't say who changed an issue.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ActivityRecord {
    pub issue_id: String,
    pub title: String,
    pub kind: ActivityKind,
    pub changes: Vec<ActivityChange>,
}

/// Everything one reconciliation changed, sent as one event
/// (`beads-watcher-batch`).
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WatcherBatch {
    pub repo_path: String,
    pub session: u32,
    pub revision: u32,
    pub kind: BatchKind,
    /// Baseline: every issue. Delta: created and updated issues.
    /// List rows ([`Issue::row`]): no long texts, no dependency
    /// arrays; activity is computed from the full issues first.
    pub upserts: Vec<IssueRow>,
    /// Ids among `upserts` that are new (delta only).
    pub created: Vec<String>,
    /// Ids that vanished (delta only).
    pub deleted: Vec<String>,
    /// Every id in bd's order, on a delta whose rows the frontend
    /// can't place by itself: it replaces updated rows where they
    /// are, drops deleted ones and appends created ones in `upserts`
    /// order. `None` when that already yields bd's order.
    pub order: Option<Vec<String>>,
    /// When the stages behind this batch happened (I1). `None` for
    /// a batch no read stands behind (a resync).
    pub timing: Option<BatchTiming>,
    /// Ids with a write in flight after this batch: their rows are
    /// what the user typed, not yet what bd confirmed (C3).
    pub pending: Vec<String>,
    pub activity: Vec<ActivityRecord>,
    pub categories: ChangeCategories,
    /// Facets of this revision (E05): set on a baseline and whenever a
    /// delta changed them, `None` when they stayed the same.
    pub facets: Option<Facets>,
}

/// The result of folding one read: the next snapshot and the batch to
/// send, if anything changed.
pub struct Folded {
    pub snapshot: Arc<Snapshot>,
    pub batch: Option<WatcherBatch>,
    /// Created + updated + deleted issues (0 for a baseline).
    pub changes: usize,
}

/// Fold a successful full read into the state after `previous` (`None`
/// before the session's first read). `store_write`: the store
/// reported a write; a read without row changes then still yields a
/// [`BatchKind::Store`] batch.
pub fn fold(
    previous: Option<&Arc<Snapshot>>,
    session: u32,
    repo_path: &str,
    read: Vec<Issue>,
    store_write: bool,
) -> Folded {
    let rows: Vec<Arc<Issue>> = dedupe(read).into_iter().map(Arc::new).collect();
    let Some(prev) = previous.filter(|p| p.session == session) else {
        let snapshot = Arc::new(Snapshot::new(session, 1, rows));
        let batch = baseline_batch(&snapshot, repo_path);
        return Folded {
            snapshot,
            batch: Some(batch),
            changes: 0,
        };
    };

    let mut upserts: Vec<IssueRow> = Vec::new();
    let mut created: Vec<String> = Vec::new();
    let mut activity: Vec<ActivityRecord> = Vec::new();
    let mut categories = ChangeCategories::default();
    let mut facets = prev.facets.clone();
    // Unchanged rows keep the previous snapshot's allocation.
    let rows: Vec<Arc<Issue>> = rows
        .into_iter()
        .map(|issue| match prev.get(&issue.id) {
            Some(old) if **old == *issue => Arc::clone(old),
            Some(old) => {
                classify(&mut categories, Some(old), &issue);
                facets.remove(old);
                facets.add(&issue);
                let changes = diff_issue(old, &issue);
                if !changes.is_empty() || old.updated_at != issue.updated_at {
                    activity.push(ActivityRecord {
                        issue_id: issue.id.clone(),
                        title: issue.title.clone(),
                        kind: ActivityKind::Updated,
                        changes,
                    });
                }
                upserts.push(issue.row());
                issue
            }
            None => {
                classify(&mut categories, None, &issue);
                facets.add(&issue);
                activity.push(ActivityRecord {
                    issue_id: issue.id.clone(),
                    title: issue.title.clone(),
                    kind: ActivityKind::Created,
                    changes: Vec::new(),
                });
                created.push(issue.id.clone());
                upserts.push(issue.row());
                issue
            }
        })
        .collect();
    let next_ids: HashSet<&str> = rows.iter().map(|i| i.id.as_str()).collect();
    let mut deleted: Vec<String> = Vec::new();
    for old in prev.rows() {
        if !next_ids.contains(old.id.as_str()) {
            facets.remove(old);
            categories.rows = true;
            categories.dependencies = true;
            activity.push(ActivityRecord {
                issue_id: old.id.clone(),
                title: old.title.clone(),
                kind: ActivityKind::Deleted,
                changes: Vec::new(),
            });
            deleted.push(old.id.clone());
        }
    }
    let changes = upserts.len() + deleted.len();
    // Same content, maybe a new order: keep bd's order but no batch.
    if changes == 0 {
        let order_changed = prev
            .rows()
            .iter()
            .zip(rows.iter())
            .any(|(a, b)| a.id != b.id);
        let revision = prev.revision + u32::from(store_write || order_changed);
        let snapshot = Arc::new(Snapshot::with_facets(session, revision, rows, facets));
        let batch = if order_changed {
            Some(baseline_batch(&snapshot, repo_path))
        } else if store_write {
            Some(WatcherBatch {
                repo_path: repo_path.to_string(),
                session,
                revision,
                kind: BatchKind::Store,
                upserts: Vec::new(),
                created: Vec::new(),
                deleted: Vec::new(),
                order: None,
                timing: None,
                pending: Vec::new(),
                activity: Vec::new(),
                categories: ChangeCategories {
                    store: true,
                    ..ChangeCategories::default()
                },
                facets: None,
            })
        } else {
            None
        };
        return Folded {
            snapshot,
            batch,
            changes: 0,
        };
    }
    // A store write that came with row changes is explained by them
    // (bd rewrote those rows): no broad reload, so a title edit
    // doesn't refetch gates, remotes or worktrees (B06). Window focus
    // still rereads gates.
    let facets_changed = facets != prev.facets;
    let snapshot = Arc::new(Snapshot::with_facets(
        session,
        prev.revision + 1,
        rows,
        facets,
    ));
    let oversized = upserts.len() > MAX_DELTA_ROWS || upserts.len() * 2 > snapshot.len().max(1);
    let batch = if oversized && snapshot.len() > MAX_DELTA_ROWS / 4 {
        let mut batch = baseline_batch(&snapshot, repo_path);
        // A large external change is still a real change: keep its
        // activity, unlike the session's first baseline.
        batch.activity = activity;
        batch
    } else {
        WatcherBatch {
            repo_path: repo_path.to_string(),
            session,
            revision: snapshot.revision,
            kind: BatchKind::Delta,
            upserts,
            order: delta_order(prev, &snapshot, &created),
            timing: None,
            pending: Vec::new(),
            created,
            deleted,
            activity,
            categories,
            facets: facets_changed.then(|| snapshot.facets.to_wire(Some(snapshot.revision))),
        }
    };
    Folded {
        snapshot,
        batch: Some(batch),
        changes,
    }
}

/// The id order a delta has to carry: `None` when the frontend's own
/// placement (previous order without the deleted ids, then the
/// created ids as the batch lists them) is already bd's order.
fn delta_order(prev: &Snapshot, next: &Snapshot, created: &[String]) -> Option<Vec<String>> {
    let next_ids: HashSet<&str> = next.rows().iter().map(|i| i.id.as_str()).collect();
    let created_ids: HashSet<&str> = created.iter().map(String::as_str).collect();
    let placed = prev
        .rows()
        .iter()
        .map(|i| i.id.as_str())
        .filter(|id| next_ids.contains(id) && !created_ids.contains(id))
        .chain(created.iter().map(String::as_str));
    if placed.eq(next.rows().iter().map(|i| i.id.as_str())) {
        None
    } else {
        Some(next.rows().iter().map(|i| i.id.clone()).collect())
    }
}

/// A baseline batch for `snapshot` (also used to heal a gap the
/// frontend reported, without a new bd call).
pub fn baseline_batch(snapshot: &Snapshot, repo_path: &str) -> WatcherBatch {
    WatcherBatch {
        repo_path: repo_path.to_string(),
        session: snapshot.session,
        revision: snapshot.revision,
        kind: BatchKind::Baseline,
        upserts: snapshot.owned_rows(),
        created: Vec::new(),
        deleted: Vec::new(),
        order: None,
        timing: None,
        pending: Vec::new(),
        activity: Vec::new(),
        categories: ChangeCategories::everything(),
        facets: Some(snapshot.facets.to_wire(Some(snapshot.revision))),
    }
}

/// A delta that only changes what is shown: rows of writes in flight
/// or just answered, or the confirmed row after a refused write
/// (C3). No read stands behind it, so it reports no activity and no
/// changed category.
pub fn view_batch(snapshot: &Snapshot, repo_path: &str, rows: Vec<IssueRow>) -> WatcherBatch {
    WatcherBatch {
        repo_path: repo_path.to_string(),
        session: snapshot.session,
        revision: snapshot.revision,
        kind: BatchKind::Delta,
        upserts: rows,
        created: Vec::new(),
        deleted: Vec::new(),
        order: None,
        timing: None,
        pending: Vec::new(),
        activity: Vec::new(),
        categories: ChangeCategories::default(),
        facets: None,
    }
}

impl Snapshot {
    /// The same state under the next revision, for a batch that
    /// changes the view without a read ([`view_batch`]).
    pub fn advanced(&self) -> Self {
        let mut next = self.clone();
        next.revision += 1;
        next
    }
}

/// Keep the last copy of an id bd emitted twice, at its first place.
fn dedupe(read: Vec<Issue>) -> Vec<Issue> {
    let mut position: HashMap<String, usize> = HashMap::with_capacity(read.len());
    let mut out: Vec<Issue> = Vec::with_capacity(read.len());
    for issue in read {
        match position.get(&issue.id) {
            Some(&i) => out[i] = issue,
            None => {
                position.insert(issue.id.clone(), out.len());
                out.push(issue);
            }
        }
    }
    out
}

fn classify(categories: &mut ChangeCategories, old: Option<&Issue>, new: &Issue) {
    categories.rows = true;
    let Some(old) = old else {
        categories.dependencies = true;
        categories.labels |= !new.labels.is_empty();
        return;
    };
    if old.status != new.status
        || old.parent != new.parent
        || old.dependencies != new.dependencies
        || old.dependents != new.dependents
        || old.dependency_count != new.dependency_count
        || old.dependent_count != new.dependent_count
    {
        categories.dependencies = true;
    }
    if old.labels != new.labels {
        categories.labels = true;
    }
    if old.comment_count != new.comment_count {
        categories.comments = true;
    }
}

fn priority_label(priority: IssuePriority) -> String {
    format!("P{}", priority as u8)
}

fn non_empty(value: Option<&str>) -> Option<String> {
    value.filter(|v| !v.is_empty()).map(str::to_owned)
}

fn issue_type_name(issue: &Issue) -> Option<String> {
    serde_json::to_value(issue.issue_type)
        .ok()
        .and_then(|v| v.as_str().map(str::to_owned))
}

fn scalar(issue: &Issue, field: ScalarField) -> Option<String> {
    match field {
        ScalarField::Status => non_empty(Some(&issue.status)),
        ScalarField::Priority => Some(priority_label(issue.priority)),
        ScalarField::Assignee => non_empty(issue.assignee.as_deref()),
        ScalarField::Title => non_empty(Some(&issue.title)),
        ScalarField::IssueType => issue_type_name(issue),
        ScalarField::Parent => non_empty(issue.parent.as_deref()),
    }
}

fn detail(issue: &Issue, field: DetailField) -> &str {
    let value = match field {
        DetailField::Description => &issue.description,
        DetailField::Notes => &issue.notes,
        DetailField::Design => &issue.design,
        DetailField::AcceptanceCriteria => &issue.acceptance_criteria,
    };
    value.as_deref().unwrap_or("")
}

const SCALAR_FIELDS: [ScalarField; 6] = [
    ScalarField::Status,
    ScalarField::Priority,
    ScalarField::Assignee,
    ScalarField::Title,
    ScalarField::IssueType,
    ScalarField::Parent,
];

const DETAIL_FIELDS: [DetailField; 4] = [
    DetailField::Description,
    DetailField::Notes,
    DetailField::Design,
    DetailField::AcceptanceCriteria,
];

/// The visible differences between two versions of an issue, in the
/// order the feed shows them. Long texts appear only by name.
pub fn diff_issue(prev: &Issue, next: &Issue) -> Vec<ActivityChange> {
    let mut changes = Vec::new();
    for field in SCALAR_FIELDS {
        let from = scalar(prev, field);
        let to = scalar(next, field);
        if from != to {
            changes.push(ActivityChange::Scalar { field, from, to });
        }
    }
    let before: HashSet<&str> = prev.labels.iter().map(|l| l.name.as_str()).collect();
    let after: HashSet<&str> = next.labels.iter().map(|l| l.name.as_str()).collect();
    let mut added: Vec<String> = after.difference(&before).map(|s| (*s).to_owned()).collect();
    let mut removed: Vec<String> = before.difference(&after).map(|s| (*s).to_owned()).collect();
    added.sort();
    removed.sort();
    if !added.is_empty() || !removed.is_empty() {
        changes.push(ActivityChange::Labels {
            field: LabelsTag::Labels,
            added,
            removed,
        });
    }
    let names: Vec<DetailField> = DETAIL_FIELDS
        .into_iter()
        .filter(|f| detail(prev, *f) != detail(next, *f))
        .collect();
    if !names.is_empty() {
        changes.push(ActivityChange::Details {
            field: DetailsTag::Details,
            names,
        });
    }
    changes
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::beads::{Label, ISSUE_STATUS_CLOSED, ISSUE_STATUS_OPEN};

    fn issue(id: &str, title: &str) -> Issue {
        Issue::test_default(id, title, ISSUE_STATUS_OPEN.to_string())
    }

    fn ids(batch: &WatcherBatch) -> Vec<&str> {
        batch.upserts.iter().map(|i| i.id.as_str()).collect()
    }

    fn start(issues: Vec<Issue>) -> Arc<Snapshot> {
        fold(None, 7, "/r", issues, false).snapshot
    }

    #[test]
    fn first_read_is_a_baseline_without_activity() {
        let folded = fold(None, 7, "/r", vec![issue("a", "A"), issue("b", "B")], false);
        let batch = folded.batch.expect("baseline");
        assert_eq!(batch.kind, BatchKind::Baseline);
        assert_eq!((batch.session, batch.revision), (7, 1));
        assert_eq!(ids(&batch), ["a", "b"]);
        assert!(batch.activity.is_empty(), "no invented activity");
        assert_eq!(batch.categories, ChangeCategories::everything());
    }

    #[test]
    fn empty_start_is_a_baseline_too() {
        let batch = fold(None, 1, "/r", Vec::new(), false)
            .batch
            .expect("baseline");
        assert_eq!(batch.kind, BatchKind::Baseline);
        assert!(batch.upserts.is_empty());
    }

    #[test]
    fn unchanged_read_sends_nothing_and_keeps_the_revision() {
        let prev = start(vec![issue("a", "A")]);
        let folded = fold(Some(&prev), 7, "/r", vec![issue("a", "A")], false);
        assert!(folded.batch.is_none());
        assert_eq!(folded.snapshot.revision, prev.revision);
        assert!(Arc::ptr_eq(&folded.snapshot.rows()[0], &prev.rows()[0]));
    }

    #[test]
    fn store_write_without_row_change_is_a_store_batch() {
        let prev = start(vec![issue("a", "A")]);
        let batch = fold(Some(&prev), 7, "/r", vec![issue("a", "A")], true)
            .batch
            .expect("store batch");
        assert_eq!(batch.kind, BatchKind::Store);
        assert_eq!(batch.revision, prev.revision + 1);
        assert!(batch.categories.store && !batch.categories.rows);
    }

    #[test]
    fn mixed_changes_travel_as_one_ordered_delta() {
        let prev = start(vec![issue("a", "A"), issue("b", "B"), issue("c", "C")]);
        let mut b = issue("b", "B2");
        b.status = ISSUE_STATUS_CLOSED.to_string();
        let folded = fold(
            Some(&prev),
            7,
            "/r",
            vec![issue("a", "A"), b, issue("d", "D")],
            false,
        );
        let batch = folded.batch.expect("delta");
        assert_eq!(batch.kind, BatchKind::Delta);
        assert_eq!(batch.revision, 2);
        assert_eq!(ids(&batch), ["b", "d"]);
        assert_eq!(batch.created, ["d"]);
        assert_eq!(batch.deleted, ["c"]);
        assert_eq!(folded.changes, 3);
        let kinds: Vec<(&str, ActivityKind)> = batch
            .activity
            .iter()
            .map(|a| (a.issue_id.as_str(), a.kind))
            .collect();
        assert_eq!(
            kinds,
            [
                ("b", ActivityKind::Updated),
                ("d", ActivityKind::Created),
                ("c", ActivityKind::Deleted)
            ]
        );
        // The deletion keeps the title it had.
        assert_eq!(batch.activity[2].title, "C");
        assert!(batch.categories.rows && batch.categories.dependencies);
        // No id twice.
        let all: HashSet<&str> = ids(&batch)
            .into_iter()
            .chain(batch.deleted.iter().map(String::as_str))
            .collect();
        assert_eq!(all.len(), 3);
    }

    /// A3: the frontend appends created rows. A row bd lists
    /// elsewhere needs the order with it; one bd appends does not.
    #[test]
    fn delta_carries_the_order_only_when_the_frontend_cannot_place_rows() {
        let prev = start(vec![issue("a", "A"), issue("b", "B"), issue("c", "C")]);
        let front = fold(
            Some(&prev),
            7,
            "/r",
            vec![
                issue("x", "X"),
                issue("a", "A"),
                issue("b", "B"),
                issue("c", "C"),
            ],
            false,
        );
        let batch = front.batch.expect("delta");
        assert_eq!(batch.kind, BatchKind::Delta);
        assert_eq!(
            batch.order.as_deref(),
            Some(&["x", "a", "b", "c"].map(String::from)[..])
        );

        let end = fold(
            Some(&prev),
            7,
            "/r",
            vec![issue("a", "A2"), issue("c", "C"), issue("y", "Y")],
            false,
        );
        let batch = end.batch.expect("delta");
        assert_eq!(batch.deleted, ["b"]);
        assert_eq!(batch.order, None);

        // An edit that also moves its row.
        let moved = fold(
            Some(&prev),
            7,
            "/r",
            vec![issue("c", "C2"), issue("a", "A"), issue("b", "B")],
            false,
        );
        let batch = moved.batch.expect("delta");
        assert_eq!(ids(&batch), ["c"]);
        assert_eq!(
            batch.order.as_deref(),
            Some(&["c", "a", "b"].map(String::from)[..])
        );
    }

    #[test]
    fn delta_applied_to_the_old_list_equals_a_full_rebuild() {
        let before: Vec<Issue> = (0..50).map(|i| issue(&format!("i{i}"), "t")).collect();
        let prev = start(before.clone());
        let mut after: Vec<Issue> = before
            .iter()
            .filter(|i| i.id != "i3" && i.id != "i40")
            .cloned()
            .collect();
        after[5].title = "changed".into();
        after.push(issue("new", "n"));
        let batch = fold(Some(&prev), 7, "/r", after.clone(), false)
            .batch
            .expect("delta");
        let mut applied: Vec<IssueRow> = before
            .into_iter()
            .filter(|i| !batch.deleted.contains(&i.id))
            .map(|i| {
                batch
                    .upserts
                    .iter()
                    .find(|u| u.id == i.id)
                    .cloned()
                    .unwrap_or_else(|| i.into_row())
            })
            .collect();
        for id in &batch.created {
            applied.push(
                batch
                    .upserts
                    .iter()
                    .find(|u| &u.id == id)
                    .cloned()
                    .expect("row"),
            );
        }
        let after: Vec<IssueRow> = after.into_iter().map(Issue::into_row).collect();
        assert_eq!(applied, after);
    }

    #[test]
    fn a_new_session_starts_with_a_baseline() {
        let prev = start(vec![issue("a", "A")]);
        let batch = fold(Some(&prev), 8, "/r", vec![issue("a", "A")], false)
            .batch
            .expect("baseline");
        assert_eq!(
            (batch.kind, batch.session, batch.revision),
            (BatchKind::Baseline, 8, 1)
        );
        assert_ne!(next_session(), next_session());
    }

    #[test]
    fn an_oversized_change_is_sent_as_a_baseline_with_activity() {
        let before: Vec<Issue> = (0..1000).map(|i| issue(&format!("i{i}"), "t")).collect();
        let prev = start(before.clone());
        let after: Vec<Issue> = before.iter().map(|i| issue(&i.id, "renamed")).collect();
        let batch = fold(Some(&prev), 7, "/r", after, false)
            .batch
            .expect("batch");
        assert_eq!(batch.kind, BatchKind::Baseline);
        assert_eq!(batch.upserts.len(), 1000);
        assert_eq!(batch.activity.len(), 1000);
    }

    #[test]
    fn ten_thousand_with_five_hundred_changes_is_one_delta() {
        let before: Vec<Issue> = (0..10_000).map(|i| issue(&format!("i{i}"), "t")).collect();
        let prev = start(before.clone());
        let mut after = before;
        for issue in after.iter_mut().take(500) {
            issue.title = "x".into();
        }
        let folded = fold(Some(&prev), 7, "/r", after, false);
        let batch = folded.batch.expect("delta");
        assert_eq!(batch.kind, BatchKind::Delta);
        assert_eq!(batch.upserts.len(), 500);
        assert_eq!(folded.changes, 500);
    }

    #[test]
    fn duplicate_ids_in_a_read_are_folded_once() {
        let folded = fold(
            None,
            1,
            "/r",
            vec![issue("a", "old"), issue("a", "new")],
            false,
        );
        let batch = folded.batch.expect("baseline");
        assert_eq!(batch.upserts.len(), 1);
        assert_eq!(batch.upserts[0].title, "new");
    }

    fn with_texts(id: &str, title: &str, size: usize) -> Issue {
        let mut issue = issue(id, title);
        let markdown = "## Heading\n\n- point with `code` and **bold**\n".repeat(size / 40 + 1);
        issue.description = Some(markdown.clone());
        issue.acceptance_criteria = Some(markdown.clone());
        issue.notes = Some(markdown.clone());
        issue.design = Some(markdown);
        issue.dependencies = vec![crate::beads::Dependency {
            dependency_id: "dep".into(),
            dependency_type: crate::beads::DependencyType::Blocks,
            blocked_by: None,
        }];
        issue
    }

    #[test]
    fn batches_carry_rows_without_long_texts_but_report_text_activity() {
        let prev = start(vec![with_texts("a", "A", 500)]);
        let mut next = with_texts("a", "A", 500);
        next.description = Some("rewritten".into());
        let folded = fold(Some(&prev), 7, "/r", vec![next], false);
        let batch = folded.batch.expect("delta");
        // A row has no field for a long text or a dependency list.
        let row = &batch.upserts[0];
        let sent = serde_json::to_value(row).expect("json");
        for field in [
            "description",
            "acceptance_criteria",
            "notes",
            "design",
            "dependencies",
            "dependents",
        ] {
            assert!(sent.get(field).is_none(), "{field} is sent in a row");
        }
        // The full issue stays in the snapshot for Rust consumers.
        let kept = folded.snapshot.get("a").expect("row");
        assert_eq!(kept.description.as_deref(), Some("rewritten"));
        assert_eq!(kept.dependencies.len(), 1);
        let json = serde_json::to_value(&batch.activity).expect("json");
        assert_eq!(json[0]["changes"][0]["names"][0], "description");

        let baseline = baseline_batch(&folded.snapshot, "/r");
        assert_eq!(baseline.upserts[0], *row);
    }

    #[test]
    fn list_rows_cut_ipc_bytes_for_long_markdown() {
        let full: Vec<Issue> = (0..1200)
            .map(|i| with_texts(&format!("i{i}"), "A title of usual length", 2_000))
            .collect();
        let rows: Vec<IssueRow> = full.iter().map(Issue::row).collect();
        let full_bytes = serde_json::to_string(&full).expect("json").len();
        let row_bytes = serde_json::to_string(&rows).expect("json").len();
        println!(
            "E04 IPC bytes, 1200 issues with long markdown: full {full_bytes}, rows {row_bytes}"
        );
        assert!(row_bytes * 10 < full_bytes, "{row_bytes} vs {full_bytes}");
        // A row keeps every list field.
        let row = &rows[0];
        assert_eq!(row.id, full[0].id);
        assert_eq!(row.title, full[0].title);
        assert_eq!(row.labels, full[0].labels);
        assert_eq!(row.dependency_count, full[0].dependency_count);
        assert_eq!(full[0].clone().into_row(), *row);
    }

    #[test]
    fn facets_follow_deltas_without_a_rescan() {
        let mut tagged = issue("a", "A");
        tagged.labels = vec![Label {
            name: "solo".into(),
            color: None,
        }];
        let prev = start(vec![tagged.clone(), issue("b", "B")]);
        let first = baseline_batch(&prev, "/r").facets.expect("baseline facets");
        assert_eq!(first.labels[0].label, "solo");

        // A title change keeps the counts: no facets in the batch.
        let mut renamed = tagged.clone();
        renamed.title = "A2".into();
        let same = fold(Some(&prev), 7, "/r", vec![renamed, issue("b", "B")], false);
        assert!(same.batch.expect("delta").facets.is_none());

        // Removing the last use of a label removes the label.
        let next = fold(
            Some(&same.snapshot),
            7,
            "/r",
            vec![issue("a", "A2"), issue("b", "B")],
            false,
        );
        let facets = next.batch.expect("delta").facets.expect("changed facets");
        assert!(facets.labels.is_empty());
        assert_eq!(facets.revision, Some(next.snapshot.revision));
        assert_eq!(
            *next.snapshot.facets(),
            FacetCounts::of(next.snapshot.rows().iter().map(|i| &**i))
        );

        // Deleting an issue updates the status counts.
        let gone = fold(Some(&next.snapshot), 7, "/r", vec![issue("a", "A2")], false);
        let facets = gone.batch.expect("delta").facets.expect("changed facets");
        assert_eq!(facets.summary.total, 1);
    }

    #[test]
    fn activity_reports_fields_like_the_feed() {
        let mut prev = issue("a", "Old");
        prev.description = Some("long text".into());
        prev.labels = vec![Label {
            name: "x".into(),
            color: None,
        }];
        let mut next = issue("a", "New");
        next.status = ISSUE_STATUS_CLOSED.to_string();
        next.priority = IssuePriority::P0;
        next.assignee = Some("ada".into());
        next.description = Some("longer text".into());
        next.labels = vec![Label {
            name: "y".into(),
            color: None,
        }];
        let changes = diff_issue(&prev, &next);
        let json = serde_json::to_value(&changes).expect("json");
        assert_eq!(
            json,
            serde_json::json!([
                { "field": "status", "from": "open", "to": "closed" },
                { "field": "priority", "from": "P2", "to": "P0" },
                { "field": "assignee", "from": null, "to": "ada" },
                { "field": "title", "from": "Old", "to": "New" },
                { "field": "labels", "added": ["y"], "removed": ["x"] },
                { "field": "details", "names": ["description"] }
            ])
        );
    }

    #[test]
    fn categories_name_what_changed() {
        let prev = start(vec![issue("a", "A")]);
        let title_only = fold(Some(&prev), 7, "/r", vec![issue("a", "B")], false)
            .batch
            .expect("delta");
        assert_eq!(
            title_only.categories,
            ChangeCategories {
                rows: true,
                ..ChangeCategories::default()
            }
        );
        let mut commented = issue("a", "A");
        commented.comment_count = 1;
        let batch = fold(Some(&prev), 7, "/r", vec![commented], false)
            .batch
            .expect("delta");
        assert!(batch.categories.comments && !batch.categories.dependencies);
    }
}
