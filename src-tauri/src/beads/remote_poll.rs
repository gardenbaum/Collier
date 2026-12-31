//! Change detection for workspaces backed by a Dolt SQL server.
//!
//! Writes from other clients never touch the local `.beads/`
//! directory, so the watcher polls the server. A poll asks Dolt for
//! the content hashes of the tables that hold user-visible state
//! (`DOLT_HASHOF_TABLE`, one cheap `bd sql` call) and re-reads the
//! issue list only when a hash moved. That also catches writes the
//! issue list doesn't show (comments, gates' dependencies, labels),
//! which then reach the frontend as a `store` batch (`beads-watcher-batch`).
//!
//! When only one table moved since the last confirmed read, the poll
//! asks for a targeted read instead of the whole list (Tempo-02
//! package 3): only `comments` → the comment counts (one `bd sql`);
//! only `issues` → the issues updated since the last read plus the
//! count, which catches a deletion. Anything else reads in full, and
//! so does [`FULL_READ_EVERY`] as before.
//!
//! The poll interval follows the main window: short while it has
//! focus, longer in the background, long while it is hidden or
//! minimized. Regaining focus polls at once.

use std::sync::atomic::{AtomicU8, Ordering};
use std::time::{Duration, Instant};

use tokio::sync::Notify;

/// What the user can see of the app, set from the main window's
/// events in `lib.rs`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum Activity {
    Focused = 0,
    Background = 1,
    Hidden = 2,
}

static ACTIVITY: AtomicU8 = AtomicU8::new(Activity::Focused as u8);
static FOCUS_GAINED: Notify = Notify::const_new();

/// Record the main window's state. Gaining focus wakes every waiting
/// poll so a change made meanwhile shows up right away.
pub fn set_activity(activity: Activity) {
    let previous = ACTIVITY.swap(activity as u8, Ordering::SeqCst);
    if activity == Activity::Focused && previous != Activity::Focused as u8 {
        FOCUS_GAINED.notify_waiters();
    }
}

fn activity() -> Activity {
    match ACTIVITY.load(Ordering::SeqCst) {
        0 => Activity::Focused,
        1 => Activity::Background,
        _ => Activity::Hidden,
    }
}

/// Time between two polls for each window state.
pub fn poll_interval(activity: Activity) -> Duration {
    match activity {
        Activity::Focused => Duration::from_secs(2),
        Activity::Background => Duration::from_secs(10),
        Activity::Hidden => Duration::from_secs(30),
    }
}

/// Wait until the next poll is due: `wait` (a backoff), or else one
/// interval for the current window state; cut short once when the
/// window gains focus.
pub async fn wait_for_next_poll(wait: Option<Duration>) {
    let notified = FOCUS_GAINED.notified();
    tokio::select! {
        () = tokio::time::sleep(wait.unwrap_or_else(|| poll_interval(activity()))) => {}
        () = notified => {}
    }
}

/// A full re-read at least this often, even when no hash moved: a
/// safety net for writes to tables the probe doesn't cover.
pub const FULL_READ_EVERY: Duration = Duration::from_secs(60);

/// Tables whose content the app shows, as polled by Beadbox. The
/// wisp tables are missing on some bd versions; the probe then falls
/// back to [`CORE_TABLES`].
const ALL_TABLES: &[&str] = &[
    "issues",
    "comments",
    "labels",
    "dependencies",
    "wisps",
    "wisp_comments",
    "wisp_labels",
    "wisp_dependencies",
];
const CORE_TABLES: &[&str] = &["issues", "comments", "labels", "dependencies"];

/// `SELECT DOLT_HASHOF_TABLE('issues') AS h0, …` for `tables`.
pub fn hash_query(tables: &[&str]) -> String {
    let columns: Vec<String> = tables
        .iter()
        .enumerate()
        .map(|(i, t)| format!("DOLT_HASHOF_TABLE('{t}') AS h{i}"))
        .collect();
    format!("SELECT {}", columns.join(", "))
}

/// The table sets to try, widest first.
pub fn table_sets() -> [&'static [&'static str]; 2] {
    [ALL_TABLES, CORE_TABLES]
}

/// What a poll should do after its probe.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PollAction {
    /// Nothing moved: no read.
    Idle,
    /// Re-read the issue list.
    Reread,
    /// A hash moved: re-read, and report the write even if the issue
    /// list didn't change.
    StoreWrite,
    /// Only one table moved: a targeted read is enough (it falls back
    /// to a full read when it cannot tell), reported as a write.
    Targeted(Targeted),
}

/// Which targeted read a moved table needs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Targeted {
    /// Only `comments` moved: read the comment counts.
    Comments,
    /// Only `issues` moved: read the issues updated since the last
    /// read and the count.
    Issues,
}

/// The targeted read for hashes `now` against `before` of table set
/// `tables` (both as [`parse_hashes`] joins them), if exactly one
/// table that has one moved.
pub fn targeted(tables: &[&str], before: &str, now: &str) -> Option<Targeted> {
    let before: Vec<&str> = before.split(',').collect();
    let now: Vec<&str> = now.split(',').collect();
    if before.len() != tables.len() || now.len() != tables.len() {
        return None;
    }
    let moved: Vec<&str> = tables
        .iter()
        .zip(before.iter().zip(&now))
        .filter(|(_, (a, b))| a != b)
        .map(|(table, _)| *table)
        .collect();
    match moved.as_slice() {
        ["comments"] => Some(Targeted::Comments),
        ["issues"] => Some(Targeted::Issues),
        _ => None,
    }
}

/// How one hash probe went (C03).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProbeOutcome {
    /// The expected hash aliases, canonical form.
    Hashes(String),
    /// This table set can't be probed here (no `bd sql`, a table or
    /// `DOLT_HASHOF_TABLE` missing): try a narrower set or give up.
    Unsupported,
    /// The probe failed for now (network, timeout, invalid answer).
    Failed,
}

/// The watcher's read progress, so a moved hash is only confirmed by
/// a read that started after it was seen (C04).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ReadProgress {
    /// Reads started so far.
    pub started: u64,
    /// Number of the last read that succeeded (0: none).
    pub last_success: u64,
}

/// Without hash support, full reads at most this often.
pub const UNSUPPORTED_READ_EVERY: Duration = Duration::from_secs(10);
/// Without hash support, probe again at most this often.
pub const CAPABILITY_RECHECK: Duration = Duration::from_secs(300);
/// Longest wait between probes after failures.
pub const MAX_BACKOFF: Duration = Duration::from_secs(60);

/// The decision after one poll: what to do and how long to wait
/// before the next one (`None`: the normal interval).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PollStep {
    pub action: PollAction,
    pub wait: Option<Duration>,
}

/// Per-workspace state of the server poll, as a plain state machine
/// so time and probe answers can be simulated in tests:
///
///   - which table set works (all 8, the 4 core ones, or none);
///   - without any, full reads every [`UNSUPPORTED_READ_EVERY`] and a
///     capability recheck every [`CAPABILITY_RECHECK`];
///   - after a failed probe, no read (a failure says nothing about the
///     data) and a wait doubling from 2 s up to [`MAX_BACKOFF`]; the
///     first good probe after that reads in full;
///   - the last *confirmed* hashes (a read that started after they
///     were seen succeeded) and the *pending* ones, so a read that
///     fails doesn't swallow the change.
#[derive(Debug)]
pub struct HashPoller {
    /// Index into [`table_sets`] of the widest set still worth trying.
    tables: usize,
    unsupported_since: Option<Instant>,
    confirmed: Option<String>,
    /// Hashes waiting for a read, and the read count when seen.
    pending: Option<(String, u64)>,
    last_read: Instant,
    failures: u32,
}

impl HashPoller {
    pub fn new(now: Instant) -> Self {
        Self {
            tables: 0,
            unsupported_since: None,
            confirmed: None,
            pending: None,
            last_read: now,
            failures: 0,
        }
    }

    /// The table set to probe now, or `None` to skip the probe
    /// (no hash support, recheck not due yet).
    pub fn probe_set(&self, now: Instant) -> Option<usize> {
        match self.unsupported_since {
            Some(since) if now.duration_since(since) < CAPABILITY_RECHECK => None,
            _ => Some(self.tables),
        }
    }

    /// A poll without a probe (no hash support): read in full now and
    /// then, but not on every tick.
    pub fn on_skipped_probe(&mut self, now: Instant) -> PollStep {
        if now.duration_since(self.last_read) >= UNSUPPORTED_READ_EVERY {
            self.last_read = now;
            return PollStep {
                action: PollAction::Reread,
                wait: None,
            };
        }
        PollStep {
            action: PollAction::Idle,
            wait: None,
        }
    }

    /// Feed one probe of table set `set`. Returns `None` when the next
    /// narrower set should be probed in the same poll.
    pub fn on_probe(
        &mut self,
        set: usize,
        outcome: ProbeOutcome,
        now: Instant,
        reads: ReadProgress,
    ) -> Option<PollStep> {
        match outcome {
            ProbeOutcome::Unsupported => {
                if set + 1 < table_sets().len() {
                    self.tables = set + 1;
                    return None;
                }
                // Nothing works: slow full reads, recheck later from
                // the widest set.
                self.tables = 0;
                let first = self.unsupported_since.is_none();
                self.unsupported_since = Some(now);
                self.last_read = now;
                Some(PollStep {
                    action: if first {
                        PollAction::Reread
                    } else {
                        PollAction::Idle
                    },
                    wait: None,
                })
            }
            ProbeOutcome::Failed => {
                self.failures = self.failures.saturating_add(1);
                let wait = Duration::from_secs(2u64 << (self.failures - 1).min(5)).min(MAX_BACKOFF);
                Some(PollStep {
                    action: PollAction::Idle,
                    wait: Some(wait),
                })
            }
            ProbeOutcome::Hashes(hashes) => {
                self.tables = set;
                self.unsupported_since = None;
                let recovered = std::mem::take(&mut self.failures) > 0;
                Some(self.on_hashes(hashes, now, reads, recovered))
            }
        }
    }

    fn on_hashes(
        &mut self,
        hashes: String,
        now: Instant,
        reads: ReadProgress,
        recovered: bool,
    ) -> PollStep {
        // A read that started after the pending hashes were seen and
        // succeeded covers them.
        if let Some((pending, seen_at)) = &self.pending {
            if reads.last_success > *seen_at {
                self.confirmed = Some(pending.clone());
                self.pending = None;
            }
        }
        let step = |action| PollStep { action, wait: None };
        if self.confirmed.as_deref() == Some(hashes.as_str()) && self.pending.is_none() {
            let due = recovered || now.duration_since(self.last_read) >= FULL_READ_EVERY;
            if due {
                self.last_read = now;
                return step(PollAction::Reread);
            }
            return step(PollAction::Idle);
        }
        if let Some((pending, _)) = &self.pending {
            if *pending == hashes {
                // Its read is running or retrying (the refresher keeps
                // the store-write reason); asking again would only
                // repeat the notification.
                return step(PollAction::Idle);
            }
        }
        let first = self.confirmed.is_none() && self.pending.is_none();
        // Only against a confirmed state with no read on the way: then
        // the moved tables are exactly what changed since a read.
        // The periodic full read is due too: take it, or a table that
        // moves on every poll would starve it forever.
        let full_due = recovered || now.duration_since(self.last_read) >= FULL_READ_EVERY;
        let narrow = match (&self.confirmed, &self.pending) {
            (Some(confirmed), None) if !full_due => {
                targeted(table_sets()[self.tables], confirmed, &hashes)
            }
            _ => None,
        };
        self.pending = Some((hashes, reads.started));
        // A targeted read is not the periodic full read: the clock for
        // that keeps running.
        if let Some(narrow) = narrow {
            return step(PollAction::Targeted(narrow));
        }
        self.last_read = now;
        // First probe of the session: a write may have landed since
        // the attach-time read, but nothing is known to have changed.
        step(if first {
            PollAction::Reread
        } else {
            PollAction::StoreWrite
        })
    }
}

/// Read the hashes out of a `bd sql --json` answer: only the aliases
/// `h0..h{count-1}` of the first row, from an envelope (`{data: …}`),
/// a bare row list, or `{rows: …}`. Field order and any metadata are
/// ignored. `None` when an alias is missing or not a non-empty string.
pub fn parse_hashes(value: &serde_json::Value, count: usize) -> Option<String> {
    let body = value.get("data").unwrap_or(value);
    let rows = body.get("rows").unwrap_or(body);
    let row = match rows {
        serde_json::Value::Array(rows) => rows.first()?,
        serde_json::Value::Object(_) => rows,
        _ => return None,
    };
    let mut out = Vec::with_capacity(count);
    for i in 0..count {
        let hash = row.get(format!("h{i}"))?.as_str()?;
        if hash.trim().is_empty() {
            return None;
        }
        out.push(hash);
    }
    Some(out.join(","))
}

/// Whether a failed probe means "this server can't" rather than "not
/// now": network and timeout errors are transient.
pub fn is_transient_failure(stderr: &str) -> bool {
    let s = stderr.to_ascii_lowercase();
    [
        "connection",
        "connect:",
        "dial tcp",
        "refused",
        "timeout",
        "timed out",
        "unreachable",
        "no route",
        "broken pipe",
        "eof",
        "i/o",
        "temporarily",
        "too many connections",
    ]
    .iter()
    .any(|needle| s.contains(needle))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn query_names_every_table() {
        assert_eq!(
            hash_query(&["issues", "comments"]),
            "SELECT DOLT_HASHOF_TABLE('issues') AS h0, DOLT_HASHOF_TABLE('comments') AS h1"
        );
    }

    fn progress(started: u64, last_success: u64) -> ReadProgress {
        ReadProgress {
            started,
            last_success,
        }
    }

    fn hashes(h: &str) -> ProbeOutcome {
        ProbeOutcome::Hashes(h.into())
    }

    #[test]
    fn reads_only_when_a_hash_moves_and_confirms_after_a_good_read() {
        let start = Instant::now();
        let at = |s: u64| start + Duration::from_secs(s);
        let mut p = HashPoller::new(start);
        let act =
            |p: &mut HashPoller, h: &str, t, r| p.on_probe(0, hashes(h), t, r).unwrap().action;
        assert_eq!(act(&mut p, "a", at(2), progress(1, 1)), PollAction::Reread);
        // Read 2 (after "a" was seen at read count 1) succeeded.
        assert_eq!(act(&mut p, "a", at(4), progress(2, 2)), PollAction::Idle);
        assert_eq!(
            act(&mut p, "b", at(6), progress(2, 2)),
            PollAction::StoreWrite
        );
        // The read for "b" failed: no second notification while the
        // refresher retries, ...
        assert_eq!(act(&mut p, "b", at(8), progress(3, 2)), PollAction::Idle);
        // ... and once a later read succeeded, "b" is confirmed.
        assert_eq!(act(&mut p, "b", at(10), progress(4, 4)), PollAction::Idle);
        assert_eq!(act(&mut p, "b", at(12), progress(4, 4)), PollAction::Idle);
    }

    /// Hashes of all eight tables, `issues` and `comments` given.
    fn eight(issues: &str, comments: &str) -> String {
        format!("{issues},{comments},l,d,w,wc,wl,wd")
    }

    #[test]
    fn one_moved_table_asks_for_a_targeted_read() {
        let start = Instant::now();
        let at = |s: u64| start + Duration::from_secs(s);
        let mut p = HashPoller::new(start);
        let mut act = |h: String, t, r| p.on_probe(0, hashes(&h), t, r).unwrap().action;
        assert_eq!(
            act(eight("i1", "c1"), at(2), progress(1, 1)),
            PollAction::Reread
        );
        assert_eq!(
            act(eight("i1", "c1"), at(4), progress(2, 2)),
            PollAction::Idle
        );
        // Only comments moved.
        assert_eq!(
            act(eight("i1", "c2"), at(6), progress(2, 2)),
            PollAction::Targeted(Targeted::Comments)
        );
        // Confirmed by the targeted read (read 3); then only issues.
        assert_eq!(
            act(eight("i1", "c2"), at(8), progress(3, 3)),
            PollAction::Idle
        );
        assert_eq!(
            act(eight("i2", "c2"), at(10), progress(3, 3)),
            PollAction::Targeted(Targeted::Issues)
        );
        assert_eq!(
            act(eight("i2", "c2"), at(12), progress(4, 4)),
            PollAction::Idle
        );
        // Both at once: the whole list.
        assert_eq!(
            act(eight("i3", "c3"), at(14), progress(4, 4)),
            PollAction::StoreWrite
        );
    }

    #[test]
    fn targeted_reads_do_not_starve_the_periodic_full_read() {
        let start = Instant::now();
        let mut p = HashPoller::new(start);
        let mut act = |h: String, t, r| p.on_probe(0, hashes(&h), t, r).unwrap().action;
        assert_eq!(
            act(eight("i1", "c1"), start, progress(1, 1)),
            PollAction::Reread
        );
        assert_eq!(
            act(eight("i1", "c1"), start, progress(2, 2)),
            PollAction::Idle
        );
        let late = start + FULL_READ_EVERY;
        // Comments moved, but the full read is due: read everything.
        assert_eq!(
            act(eight("i1", "c2"), late, progress(2, 2)),
            PollAction::StoreWrite
        );
        // Confirmed by that read; the next comment change is narrow again.
        assert_eq!(
            act(eight("i1", "c2"), late, progress(3, 3)),
            PollAction::Idle
        );
        assert_eq!(
            act(eight("i1", "c3"), late, progress(3, 3)),
            PollAction::Targeted(Targeted::Comments)
        );
    }

    #[test]
    fn a_change_while_a_read_is_pending_reads_in_full() {
        let start = Instant::now();
        let mut p = HashPoller::new(start);
        let mut act = |h: String, r| p.on_probe(0, hashes(&h), start, r).unwrap().action;
        assert_eq!(act(eight("i1", "c1"), progress(1, 1)), PollAction::Reread);
        assert_eq!(act(eight("i1", "c1"), progress(2, 2)), PollAction::Idle);
        assert_eq!(
            act(eight("i1", "c2"), progress(2, 2)),
            PollAction::Targeted(Targeted::Comments)
        );
        // The targeted read hasn't finished: compared with nothing
        // confirmed, the next move needs the whole list.
        assert_eq!(
            act(eight("i2", "c2"), progress(3, 2)),
            PollAction::StoreWrite
        );
    }

    #[test]
    fn targeted_needs_exactly_one_known_table() {
        let tables = ["issues", "comments", "labels", "dependencies"];
        assert_eq!(
            targeted(&tables, "a,b,c,d", "a,x,c,d"),
            Some(Targeted::Comments)
        );
        assert_eq!(
            targeted(&tables, "a,b,c,d", "x,b,c,d"),
            Some(Targeted::Issues)
        );
        assert_eq!(targeted(&tables, "a,b,c,d", "a,b,x,d"), None);
        assert_eq!(targeted(&tables, "a,b,c,d", "a,b,c,d"), None);
        assert_eq!(targeted(&tables, "a,b,c", "a,x,c"), None);
    }

    #[test]
    fn two_new_hash_states_during_a_read_each_notify_once() {
        let start = Instant::now();
        let mut p = HashPoller::new(start);
        let act =
            |p: &mut HashPoller, h: &str, r| p.on_probe(0, hashes(h), start, r).unwrap().action;
        act(&mut p, "a", progress(1, 1));
        act(&mut p, "a", progress(2, 2));
        assert_eq!(act(&mut p, "b", progress(2, 2)), PollAction::StoreWrite);
        assert_eq!(act(&mut p, "c", progress(3, 2)), PollAction::StoreWrite);
        assert_eq!(act(&mut p, "c", progress(4, 4)), PollAction::Idle);
    }

    #[test]
    fn re_reads_periodically() {
        let start = Instant::now();
        let mut p = HashPoller::new(start);
        let act = |p: &mut HashPoller, t, r| p.on_probe(0, hashes("a"), t, r).unwrap().action;
        assert_eq!(act(&mut p, start, progress(1, 1)), PollAction::Reread);
        assert_eq!(
            act(&mut p, start + Duration::from_secs(2), progress(2, 2)),
            PollAction::Idle
        );
        assert_eq!(
            act(&mut p, start + FULL_READ_EVERY, progress(2, 2)),
            PollAction::Reread
        );
        assert_eq!(
            act(
                &mut p,
                start + FULL_READ_EVERY + Duration::from_secs(2),
                progress(3, 3)
            ),
            PollAction::Idle
        );
    }

    #[test]
    fn falls_back_from_eight_to_four_tables() {
        let start = Instant::now();
        let mut p = HashPoller::new(start);
        assert_eq!(p.probe_set(start), Some(0));
        assert!(p
            .on_probe(0, ProbeOutcome::Unsupported, start, progress(0, 0))
            .is_none());
        assert_eq!(p.probe_set(start), Some(1));
        let step = p.on_probe(1, hashes("a"), start, progress(1, 1)).unwrap();
        assert_eq!(step.action, PollAction::Reread);
        // The narrower set sticks.
        assert_eq!(p.probe_set(start + Duration::from_secs(2)), Some(1));
    }

    #[test]
    fn without_sql_reads_slowly_and_rechecks_every_five_minutes() {
        let start = Instant::now();
        let at = |s: u64| start + Duration::from_secs(s);
        let mut p = HashPoller::new(start);
        assert!(p
            .on_probe(0, ProbeOutcome::Unsupported, at(0), progress(0, 0))
            .is_none());
        let step = p
            .on_probe(1, ProbeOutcome::Unsupported, at(0), progress(0, 0))
            .unwrap();
        assert_eq!(step.action, PollAction::Reread);

        // Count bd processes over five minutes of 2 s polls.
        let mut processes = 0;
        let mut probes = 0;
        for t in (2..300).step_by(2) {
            match p.probe_set(at(t)) {
                Some(_) => probes += 1,
                None => {
                    if p.on_skipped_probe(at(t)).action == PollAction::Reread {
                        processes += 1;
                    }
                }
            }
        }
        assert_eq!(probes, 0, "no capability probe before five minutes");
        assert!(processes <= 30, "{processes} full reads in five minutes");
        assert_eq!(p.probe_set(at(300)), Some(0), "recheck after five minutes");
        // Support came back: hashes again, and a read.
        let step = p.on_probe(0, hashes("a"), at(300), progress(5, 5)).unwrap();
        assert_ne!(step.action, PollAction::Idle);
        assert_eq!(p.probe_set(at(302)), Some(0));
    }

    #[test]
    fn failures_back_off_without_reading_and_recovery_reads_in_full() {
        let start = Instant::now();
        let mut p = HashPoller::new(start);
        p.on_probe(0, hashes("a"), start, progress(1, 1));
        p.on_probe(0, hashes("a"), start, progress(2, 2));
        let mut waits = Vec::new();
        for _ in 0..8 {
            let step = p
                .on_probe(0, ProbeOutcome::Failed, start, progress(2, 2))
                .unwrap();
            assert_eq!(step.action, PollAction::Idle, "a failure is no data change");
            waits.push(step.wait.unwrap().as_secs());
        }
        assert_eq!(waits, [2, 4, 8, 16, 32, 60, 60, 60]);
        let step = p.on_probe(0, hashes("a"), start, progress(2, 2)).unwrap();
        assert_eq!(step.action, PollAction::Reread, "recovery reads in full");
        assert_eq!(step.wait, None);
    }

    #[test]
    fn parses_only_the_expected_aliases() {
        use serde_json::json;
        let a = json!({"schema_version": 1, "data": [{"h1": "y", "h0": "x", "meta": 3}]});
        let b = json!([{"h0": "x", "h1": "y"}]);
        let c = json!({"data": {"rows": [{"h0": "x", "h1": "y", "took_ms": 9}]}});
        for value in [&a, &b, &c] {
            assert_eq!(parse_hashes(value, 2).as_deref(), Some("x,y"), "{value}");
        }
        assert_eq!(parse_hashes(&json!([{"h0": "x"}]), 2), None);
        assert_eq!(parse_hashes(&json!([{"h0": "", "h1": "y"}]), 2), None);
        assert_eq!(parse_hashes(&json!([{"h0": 1, "h1": "y"}]), 2), None);
        assert_eq!(parse_hashes(&json!([]), 1), None);
        assert_eq!(parse_hashes(&json!("text"), 1), None);
    }

    #[test]
    fn tells_network_errors_from_missing_support() {
        assert!(is_transient_failure(
            "dial tcp 10.0.0.1:3306: connect: connection refused"
        ));
        assert!(is_transient_failure("context deadline exceeded (Timeout)"));
        assert!(!is_transient_failure(
            "Error 1105: function DOLT_HASHOF_TABLE not found"
        ));
        assert!(!is_transient_failure("table not found: wisps"));
        assert!(!is_transient_failure("unknown command \"sql\" for \"bd\""));
    }

    #[test]
    fn interval_follows_the_window() {
        assert!(poll_interval(Activity::Focused) < poll_interval(Activity::Background));
        assert!(poll_interval(Activity::Background) < poll_interval(Activity::Hidden));
    }

    #[tokio::test]
    async fn focus_cuts_the_wait_short() {
        set_activity(Activity::Hidden);
        let waiting = tokio::spawn(wait_for_next_poll(None));
        tokio::task::yield_now().await;
        set_activity(Activity::Focused);
        tokio::time::timeout(Duration::from_secs(1), waiting)
            .await
            .expect("focus must end the wait")
            .expect("join");
    }
}
