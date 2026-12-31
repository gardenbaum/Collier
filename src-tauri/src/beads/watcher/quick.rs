//! The quick read (Tempo-01 package 2): before a full read, the issues
//! updated since shortly before the last full read, laid over the
//! snapshot and sent at once. The full read right after confirms them.

use super::*;

/// How a [`Refresher`] reads the issues updated since a moment (RFC
/// 3339): [`quick_via_bd`] in production, scripted in tests.
pub(super) type QuickFn = Box<dyn Fn(PathBuf, String) -> IssueRead + Send + Sync>;

pub(super) fn quick_via_bd() -> QuickFn {
    Box::new(|repo_path, since| {
        Box::pin(async move {
            use crate::beads::adapter::{source_for, Lane};
            source_for(&repo_path)
                .updated_since(&repo_path, &since, Lane::Background)
                .await
                .map_err(|e| log::debug!("quick read failed for {}: {e:?}", repo_path.display()))
                .ok()
        })
    })
}

/// From this many issues on, a change is first read quickly (Tempo-01
/// package 2): below it a full read is about as fast as the quick one
/// (bd's process start dominates; 1,200 issues: 450 ms against 380 ms).
pub(super) const QUICK_READ_MIN_ISSUES: usize = 2_000;

/// How far before the last full read's start the quick read looks.
/// Generous on purpose: issues written by another machine carry that
/// machine's clock, and reading an unchanged issue again costs nothing
/// (it diffs empty).
const QUICK_READ_MARGIN_MS: u64 = 60_000;

impl<S: EventSink> RefresherInner<S> {
    /// The quick read for the read about to start, when it pays: a
    /// snapshot of at least [`QUICK_READ_MIN_ISSUES`] and a full read
    /// to look after.
    pub(super) fn quick_read(&self) -> Option<IssueRead> {
        let quick = self.quick.as_ref()?;
        let since_ms = self.quick_since_ms.load(Ordering::SeqCst);
        if since_ms == 0 || self.last_read_failed.load(Ordering::SeqCst) {
            return None;
        }
        let rows = self.snapshot.current()?.rows().len();
        if rows < QUICK_READ_MIN_ISSUES {
            return None;
        }
        let since = quick_since(since_ms)?;
        Some(quick(self.repo_path.clone(), since))
    }

    /// Wait for the full read, after the quick read if there is one.
    /// The quick read goes first, not beside it: bd processes on one
    /// embedded store wait for each other (10,000 issues: a query
    /// beside a full list took 4.4 s instead of 0.5 s). The full read
    /// then confirms it and brings what the quick read cannot see
    /// (comments, labels, dependencies, deletions). `None`: the
    /// watcher stopped.
    pub(super) async fn await_read(
        &self,
        read: IssueRead,
        quick: Option<IssueRead>,
        requested_at: u64,
    ) -> Option<Option<Vec<Issue>>> {
        if let Some(quick) = quick {
            let started = Instant::now();
            let started_at = unix_ms();
            tokio::select! {
                () = self.until_stopped() => return None,
                changed = quick => {
                    if let Some(changed) = changed {
                        self.fold_quick(changed, elapsed_ms(started), ReadTiming {
                            requested_at,
                            read_started_at: started_at,
                            read_finished_at: unix_ms(),
                        });
                    }
                }
            }
        }
        tokio::select! {
            () = self.until_stopped() => None,
            issues = read => Some(issues),
        }
    }

    /// Lay the updated issues over the snapshot and send what changed.
    /// The snapshot's generation stays: views still wait for the full
    /// read (an issue deleted meanwhile is only gone after it).
    pub(super) fn fold_quick(&self, changed: Vec<Issue>, read_ms: u32, timing: ReadTiming) {
        if changed.is_empty() || self.stopped.load(Ordering::SeqCst) {
            return;
        }
        let Some(current) = self.snapshot.current() else {
            return;
        };
        let mut by_id: std::collections::HashMap<String, Issue> = changed
            .into_iter()
            .map(|issue| (issue.id.clone(), issue))
            .collect();
        let mut merged: Vec<Issue> = current
            .rows()
            .iter()
            .map(|row| by_id.remove(&row.id).unwrap_or_else(|| (**row).clone()))
            .collect();
        // New issues: at the end, in id order; the full read puts them
        // where bd lists them.
        let mut new: Vec<Issue> = by_id.into_values().collect();
        new.sort_by(|a, b| a.id.cmp(&b.id));
        merged.extend(new);
        // Timed like a full read, so the diagnostics measure the quick
        // path; no generation, so writes stay pending until the full read.
        let folded = self.fold_timed(merged, false, Some(timing), None);
        stats::record_reconcile(stats::ReconcileSample {
            seq: stats::next_reconcile_seq(),
            kind: stats::ReconcileKind::QuickRead,
            outcome: folded.outcome,
            read_ms,
            diff_ms: folded.diff_ms,
            batch_size: folded.batch_size,
            issues: folded.issues,
        });
    }
}

/// The moment a quick read looks after: [`QUICK_READ_MARGIN_MS`]
/// before `since_ms`, as RFC 3339 in UTC (what `bd query` takes).
pub(super) fn quick_since(since_ms: u64) -> Option<String> {
    let at = i64::try_from(since_ms.saturating_sub(QUICK_READ_MARGIN_MS)).ok()?;
    let at = chrono::DateTime::<chrono::Utc>::from_timestamp_millis(at)?;
    Some(at.format("%Y-%m-%dT%H:%M:%SZ").to_string())
}
