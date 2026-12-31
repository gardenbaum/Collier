//! Property tests for the fold and the activity diff (Tempo-01
//! package 8, Collier-3jg.16). The frontend's fast-check tests cover
//! how it applies batches; these cover what Rust sends: for any two
//! reads, applying the batch to the old rows gives the new rows.

use proptest::prelude::*;

use super::*;
use crate::beads::{Label, ISSUE_STATUS_CLOSED, ISSUE_STATUS_OPEN};

/// One issue drawn from a small pool of ids and values, so two reads
/// share many ids and many rows stay equal.
fn arb_issue() -> impl Strategy<Value = Issue> {
    (
        0u8..16,
        prop::sample::select(vec!["A", "B", "C", "a longer title"]),
        any::<bool>(),
        prop::collection::btree_set(prop::sample::select(vec!["x", "y", "z"]), 0..3),
        0u32..3,
        prop::option::of(prop::sample::select(vec!["ada", "bob"])),
    )
        .prop_map(|(n, title, closed, labels, comments, assignee)| {
            let status = if closed {
                ISSUE_STATUS_CLOSED
            } else {
                ISSUE_STATUS_OPEN
            };
            let mut issue = Issue::test_default(&format!("i{n}"), title, status.to_string());
            issue.labels = labels
                .into_iter()
                .map(|name| Label {
                    name: name.to_string(),
                    color: None,
                })
                .collect();
            issue.comment_count = comments;
            issue.assignee = assignee.map(str::to_string);
            issue
        })
}

fn arb_read() -> impl Strategy<Value = Vec<Issue>> {
    prop::collection::vec(arb_issue(), 0..24)
}

/// What the frontend does with a batch (`workspace-rows.ts`): a
/// baseline replaces everything; a delta replaces updated rows in
/// place, drops deleted ones, appends created ones in `upserts`
/// order, then follows `order` when the batch carries one.
fn apply(rows: &[IssueRow], batch: &WatcherBatch) -> Vec<IssueRow> {
    if batch.kind == BatchKind::Baseline {
        return batch.upserts.clone();
    }
    let by_id: HashMap<&str, &IssueRow> =
        batch.upserts.iter().map(|r| (r.id.as_str(), r)).collect();
    let created: HashSet<&str> = batch.created.iter().map(String::as_str).collect();
    let mut out: Vec<IssueRow> = rows
        .iter()
        .filter(|r| !batch.deleted.contains(&r.id))
        .map(|r| {
            by_id
                .get(r.id.as_str())
                .map_or_else(|| r.clone(), |u| (*u).clone())
        })
        .collect();
    out.extend(
        batch
            .upserts
            .iter()
            .filter(|r| created.contains(r.id.as_str()))
            .cloned(),
    );
    if let Some(order) = &batch.order {
        let pos: HashMap<&str, usize> = order
            .iter()
            .enumerate()
            .map(|(i, id)| (id.as_str(), i))
            .collect();
        out.sort_by_key(|r| pos.get(r.id.as_str()).copied().unwrap_or(usize::MAX));
    }
    out
}

fn rows_of(snapshot: &Snapshot) -> Vec<IssueRow> {
    snapshot.owned_rows()
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(512))]

    #[test]
    fn a_batch_turns_the_old_rows_into_the_new_ones(
        before in arb_read(),
        after in arb_read(),
        store_write in any::<bool>(),
    ) {
        let prev = fold(None, 3, "/r", before, false).snapshot;
        let folded = fold(Some(&prev), 3, "/r", after, store_write);
        let old_rows = rows_of(&prev);
        let new_rows = rows_of(&folded.snapshot);
        match &folded.batch {
            None => {
                prop_assert_eq!(&old_rows, &new_rows);
                prop_assert_eq!(folded.snapshot.revision, prev.revision);
            }
            Some(batch) => {
                prop_assert_eq!(apply(&old_rows, batch), new_rows);
                prop_assert_eq!(batch.revision, prev.revision + 1);
                prop_assert_eq!(batch.revision, folded.snapshot.revision);
                prop_assert_eq!(batch.session, 3);
            }
        }
    }

    #[test]
    fn a_delta_names_each_id_once_and_counts_its_changes(
        before in arb_read(),
        after in arb_read(),
    ) {
        let prev = fold(None, 3, "/r", before, false).snapshot;
        let folded = fold(Some(&prev), 3, "/r", after, false);
        let Some(batch) = folded.batch else { return Ok(()); };
        if batch.kind != BatchKind::Delta {
            return Ok(());
        }
        let upserted: HashSet<&str> = batch.upserts.iter().map(|r| r.id.as_str()).collect();
        prop_assert_eq!(upserted.len(), batch.upserts.len(), "an id twice in upserts");
        for id in &batch.deleted {
            prop_assert!(!upserted.contains(id.as_str()), "{} upserted and deleted", id);
            prop_assert!(folded.snapshot.get(id).is_none());
        }
        for id in &batch.created {
            prop_assert!(upserted.contains(id.as_str()));
            prop_assert!(prev.get(id).is_none());
        }
        prop_assert_eq!(folded.changes, batch.upserts.len() + batch.deleted.len());
        prop_assert!(batch.categories.rows);
    }

    #[test]
    fn facets_kept_incrementally_equal_a_full_count(
        reads in prop::collection::vec(arb_read(), 1..6),
    ) {
        let mut snapshot: Option<Arc<Snapshot>> = None;
        for read in reads {
            let folded = fold(snapshot.as_ref(), 3, "/r", read, false);
            let full = FacetCounts::of(folded.snapshot.rows().iter().map(|i| &**i));
            prop_assert_eq!(folded.snapshot.facets(), &full);
            snapshot = Some(folded.snapshot);
        }
    }

    #[test]
    fn a_new_order_of_the_same_rows_still_lands(
        (before, shuffled) in arb_read().prop_flat_map(|read| {
            let shuffled = Just(read.clone()).prop_shuffle();
            (Just(read), shuffled)
        }),
    ) {
        let prev = fold(None, 3, "/r", before, false).snapshot;
        let folded = fold(Some(&prev), 3, "/r", shuffled, false);
        let new_rows = rows_of(&folded.snapshot);
        let landed = folded
            .batch
            .as_ref()
            .map_or_else(|| rows_of(&prev), |batch| apply(&rows_of(&prev), batch));
        prop_assert_eq!(landed, new_rows);
    }

    #[test]
    fn an_issue_differs_from_itself_in_nothing(issue in arb_issue()) {
        prop_assert!(diff_issue(&issue, &issue).is_empty());
    }

    #[test]
    fn a_title_change_is_always_reported(issue in arb_issue(), title in "[a-z]{1,8}") {
        let mut next = issue.clone();
        next.title = format!("{} {title}", issue.title);
        let changes = serde_json::to_value(diff_issue(&issue, &next)).expect("json");
        let titled = changes
            .as_array()
            .expect("array")
            .iter()
            .any(|c| c["field"] == "title");
        prop_assert!(titled);
    }
}
