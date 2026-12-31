//! Targeted reads (Tempo-02 package 3): in server mode, when the poll
//! saw only one table move, the watcher reads only what that table can
//! change and lays it over the snapshot, instead of the whole list.
//!
//! - Only `comments` moved: the comment count of every issue, one
//!   `bd sql` call. The changed row goes out in a batch as after a
//!   full read, which makes the open detail reload its comments.
//! - Only `issues` moved: the issues updated since shortly before the
//!   last read (as the quick read) and the number of issues. A count
//!   that doesn't add up (an issue deleted, or one the update time
//!   misses) falls back to the full read.
//!
//! Whatever the targeted read cannot answer falls back to the full read
//! in the same pass, and the poll's periodic full read stays.

use std::collections::HashMap;

use super::*;
use crate::beads::remote_poll::Targeted;

/// What a targeted read asks bd.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum TargetedQuery {
    Comments,
    Issues { since: String },
}

/// bd's answer to a [`TargetedQuery`].
#[derive(Debug, Clone)]
pub(super) enum TargetedAnswer {
    /// Comments per issue id; an issue without any is absent.
    CommentCounts(HashMap<String, u32>),
    /// The issues updated since, and the number of all issues.
    Issues { changed: Vec<Issue>, total: u64 },
}

pub(super) type TargetedRead = Pin<Box<dyn Future<Output = Option<TargetedAnswer>> + Send>>;

/// How a [`Refresher`] runs a targeted read: [`targeted_via_bd`] in
/// production, scripted in tests.
pub(super) type TargetedFn = Box<dyn Fn(PathBuf, TargetedQuery) -> TargetedRead + Send + Sync>;

/// One row of the comment-count query.
#[derive(Debug, serde::Deserialize)]
struct CommentCount {
    issue_id: String,
    c: u32,
}

const COMMENT_COUNTS_SQL: &str = "SELECT issue_id, COUNT(*) AS c FROM comments GROUP BY issue_id";

pub(super) fn targeted_via_bd() -> TargetedFn {
    Box::new(|repo_path, query| {
        Box::pin(async move {
            use crate::beads::adapter::{source_for, Lane};
            let answer = match query {
                TargetedQuery::Comments => {
                    let rows = crate::beads::runner::run_bd_envelope::<Option<Vec<CommentCount>>>(
                        // Read-only, so it neither bumps the workspace generation
                        // nor counts as a write.
                        &["--readonly", "sql", "--json", COMMENT_COUNTS_SQL],
                        &repo_path,
                    )
                    .await
                    .map_err(|e| log::debug!("comment counts failed: {e:?}"))
                    .ok()?;
                    TargetedAnswer::CommentCounts(
                        rows.unwrap_or_default()
                            .into_iter()
                            .map(|row| (row.issue_id, row.c))
                            .collect(),
                    )
                }
                TargetedQuery::Issues { since } => {
                    let source = source_for(&repo_path);
                    // One after the other: bd processes on one store
                    // wait for each other anyway.
                    let changed = source
                        .updated_since(&repo_path, &since, Lane::Background)
                        .await
                        .map_err(|e| log::debug!("targeted issue read failed: {e:?}"))
                        .ok()?;
                    let total = source
                        .count(&repo_path, Lane::Background)
                        .await
                        .map_err(|e| log::debug!("targeted count failed: {e:?}"))
                        .ok()?;
                    TargetedAnswer::Issues { changed, total }
                }
            };
            Some(answer)
        })
    })
}

/// The snapshot `rows` with `answer` laid over, or `None` when the
/// answer doesn't add up and the whole list has to be read.
pub(super) fn apply_targeted(rows: &[Arc<Issue>], answer: TargetedAnswer) -> Option<Vec<Issue>> {
    match answer {
        TargetedAnswer::CommentCounts(counts) => Some(
            rows.iter()
                .map(|row| {
                    let count = counts.get(&row.id).copied().unwrap_or(0);
                    if row.comment_count == count {
                        (**row).clone()
                    } else {
                        Issue {
                            comment_count: count,
                            ..(**row).clone()
                        }
                    }
                })
                .collect(),
        ),
        TargetedAnswer::Issues { changed, total } => {
            let mut by_id: HashMap<String, Issue> = changed
                .into_iter()
                .map(|issue| (issue.id.clone(), issue))
                .collect();
            let mut merged: Vec<Issue> = rows
                .iter()
                .map(|row| by_id.remove(&row.id).unwrap_or_else(|| (**row).clone()))
                .collect();
            let mut new: Vec<Issue> = by_id.into_values().collect();
            new.sort_by(|a, b| a.id.cmp(&b.id));
            merged.extend(new);
            (u64::try_from(merged.len()).ok()? == total).then_some(merged)
        }
    }
}

impl<S: EventSink> RefresherInner<S> {
    /// The targeted read for `kind`, falling back to the full read in
    /// the same future; `None` when it doesn't apply (no targeted
    /// reader, no snapshot, a small workspace, no last read to start
    /// from), and the caller reads in full.
    pub(super) fn targeted_read(self: &Arc<Self>, kind: Targeted) -> Option<IssueRead> {
        let read = self.targeted.get()?;
        let snapshot = self.snapshot.current()?;
        if snapshot.rows().len() < QUICK_READ_MIN_ISSUES
            || self.last_read_failed.load(Ordering::SeqCst)
        {
            return None;
        }
        let query = match kind {
            Targeted::Comments => TargetedQuery::Comments,
            Targeted::Issues => {
                let since_ms = self.quick_since_ms.load(Ordering::SeqCst);
                if since_ms == 0 {
                    return None;
                }
                TargetedQuery::Issues {
                    since: quick_since(since_ms)?,
                }
            }
        };
        let answer = read(self.repo_path.clone(), query);
        // The full read is only made when needed: a read future may
        // take its place in bd's queue as soon as it exists.
        let inner = Arc::clone(self);
        Some(Box::pin(async move {
            let answer = answer.await;
            log::debug!(
                "targeted read {kind:?}: {}",
                match &answer {
                    None => "no answer".to_owned(),
                    Some(TargetedAnswer::CommentCounts(c)) =>
                        format!("{} issues with comments", c.len()),
                    Some(TargetedAnswer::Issues { changed, total }) =>
                        format!("{} updated, {total} in all", changed.len()),
                }
            );
            if let Some(rows) = answer.and_then(|answer| apply_targeted(snapshot.rows(), answer)) {
                crate::beads::stats::record_watcher_event(match kind {
                    Targeted::Comments => "targeted-read-comments",
                    Targeted::Issues => "targeted-read-issues",
                });
                return Some(rows);
            }
            crate::beads::stats::record_watcher_event("targeted-read-fallback");
            (inner.read)(inner.repo_path.clone()).await
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn rows(ids: &[(&str, u32)]) -> Vec<Arc<Issue>> {
        let rows: Vec<serde_json::Value> = ids
            .iter()
            .map(|(id, comments)| {
                json!({"id": id, "title": id, "status": "open", "priority": 2,
                       "issue_type": "task", "created_at": "2026-12-01T00:00:00Z",
                       "comment_count": comments})
            })
            .collect();
        crate::beads::adapter::parse_issues(json!({ "data": rows }))
            .expect("parse")
            .into_iter()
            .map(Arc::new)
            .collect()
    }

    #[test]
    fn comment_counts_replace_every_count() {
        let before = rows(&[("a", 0), ("b", 2), ("c", 1)]);
        let counts = HashMap::from([("a".to_owned(), 1), ("b".to_owned(), 2)]);
        let after = apply_targeted(&before, TargetedAnswer::CommentCounts(counts)).expect("rows");
        let got: Vec<(String, u32)> = after.into_iter().map(|i| (i.id, i.comment_count)).collect();
        assert_eq!(got, vec![("a".into(), 1), ("b".into(), 2), ("c".into(), 0)]);
    }

    #[test]
    fn updated_issues_are_laid_over_and_new_ones_appended() {
        let before = rows(&[("a", 0), ("b", 0)]);
        let mut changed: Vec<Issue> = rows(&[("b", 5), ("z", 0)])
            .into_iter()
            .map(|i| (*i).clone())
            .collect();
        changed[0].title = "renamed".into();
        let after =
            apply_targeted(&before, TargetedAnswer::Issues { changed, total: 3 }).expect("rows");
        let got: Vec<(String, String)> = after.into_iter().map(|i| (i.id, i.title)).collect();
        assert_eq!(
            got,
            vec![
                ("a".into(), "a".into()),
                ("b".into(), "renamed".into()),
                ("z".into(), "z".into())
            ]
        );
    }

    #[test]
    fn a_count_that_does_not_add_up_reads_in_full() {
        let before = rows(&[("a", 0), ("b", 0)]);
        // One issue was deleted: bd counts 1, the overlay still has 2.
        assert!(apply_targeted(
            &before,
            TargetedAnswer::Issues {
                changed: Vec::new(),
                total: 1
            }
        )
        .is_none());
    }
}
