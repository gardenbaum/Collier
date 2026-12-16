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

/// Wait until the next poll is due: one interval for the current
/// window state, cut short when the window gains focus.
pub async fn wait_for_next_poll() {
    let notified = FOCUS_GAINED.notified();
    tokio::select! {
        () = tokio::time::sleep(poll_interval(activity())) => {}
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
}

/// The last hashes a workspace's polls saw.
#[derive(Debug)]
pub struct HashWatch {
    last: Option<String>,
    last_read: Instant,
}

impl HashWatch {
    pub fn new(now: Instant) -> Self {
        Self {
            last: None,
            last_read: now,
        }
    }

    /// Decide on a poll's probe result (`None`: the probe failed,
    /// e.g. a bd without `bd sql`, so fall back to re-reading).
    pub fn on_probe(&mut self, probe: Option<String>, now: Instant) -> PollAction {
        let action = match probe {
            None => PollAction::Reread,
            Some(hashes) => {
                let previous = self.last.replace(hashes);
                match previous {
                    // First probe: a write may have landed since the
                    // attach-time read.
                    None => PollAction::Reread,
                    Some(prev) if Some(&prev) != self.last.as_ref() => PollAction::StoreWrite,
                    Some(_) if now.duration_since(self.last_read) >= FULL_READ_EVERY => {
                        PollAction::Reread
                    }
                    Some(_) => PollAction::Idle,
                }
            }
        };
        if action != PollAction::Idle {
            self.last_read = now;
        }
        action
    }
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

    #[test]
    fn reads_only_when_a_hash_moves() {
        let start = Instant::now();
        let mut watch = HashWatch::new(start);
        let at = |s: u64| start + Duration::from_secs(s);
        assert_eq!(watch.on_probe(Some("a".into()), at(2)), PollAction::Reread);
        assert_eq!(watch.on_probe(Some("a".into()), at(4)), PollAction::Idle);
        assert_eq!(
            watch.on_probe(Some("b".into()), at(6)),
            PollAction::StoreWrite
        );
        assert_eq!(watch.on_probe(Some("b".into()), at(8)), PollAction::Idle);
    }

    #[test]
    fn re_reads_periodically_and_when_the_probe_fails() {
        let start = Instant::now();
        let mut watch = HashWatch::new(start);
        assert_eq!(watch.on_probe(Some("a".into()), start), PollAction::Reread);
        assert_eq!(
            watch.on_probe(Some("a".into()), start + FULL_READ_EVERY),
            PollAction::Reread
        );
        assert_eq!(
            watch.on_probe(
                Some("a".into()),
                start + FULL_READ_EVERY + Duration::from_secs(2)
            ),
            PollAction::Idle
        );
        assert_eq!(
            watch.on_probe(None, start + FULL_READ_EVERY + Duration::from_secs(4)),
            PollAction::Reread
        );
    }

    #[test]
    fn interval_follows_the_window() {
        assert!(poll_interval(Activity::Focused) < poll_interval(Activity::Background));
        assert!(poll_interval(Activity::Background) < poll_interval(Activity::Hidden));
    }

    #[tokio::test]
    async fn focus_cuts_the_wait_short() {
        set_activity(Activity::Hidden);
        let waiting = tokio::spawn(wait_for_next_poll());
        tokio::task::yield_now().await;
        set_activity(Activity::Focused);
        tokio::time::timeout(Duration::from_secs(1), waiting)
            .await
            .expect("focus must end the wait")
            .expect("join");
    }
}
