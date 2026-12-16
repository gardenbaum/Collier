//! Runtime statistics of Collier's `bd` calls and watcher events for
//! the diagnostics window (Collier wave «Mensch und Agenten im Blick»,
//! package 5).
//!
//! Every `bd` invocation through the runner records its subcommand,
//! duration and outcome; the watcher records each event it emits.
//! Only the last [`CALL_WINDOW`] calls are kept for percentiles; the
//! per-minute rates come from per-second counters over the last
//! minute, so they stay exact however many calls arrive. The cost is
//! a few kilobytes whatever the session length. Nothing is written to
//! disk.
//!
//! [`bd_measure_startup`] runs `bd --version` a few times in a row: it
//! does no database work, so its duration is close to bd's pure
//! process start cost — the number that decides whether a long-lived
//! `bd serve` would pay off.

use std::collections::{BTreeMap, VecDeque};
use std::path::PathBuf;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use specta::Type;

use super::runner;
use super::types::BdError;

/// Number of recent calls kept for rates and percentiles.
pub const CALL_WINDOW: usize = 500;

struct CallRecord {
    at: Instant,
    millis: u32,
    command: String,
    ok: bool,
}

/// Calls and failures that finished within one second of uptime.
struct SecondBucket {
    second: u64,
    calls: u32,
    errors: u32,
}

/// Seconds a rate looks back.
const RATE_WINDOW_SECS: u64 = 60;

struct Stats {
    started: Instant,
    calls_total: u32,
    calls: VecDeque<CallRecord>,
    /// Per-second counts of the last [`RATE_WINDOW_SECS`], oldest first.
    seconds: VecDeque<SecondBucket>,
    watcher_events: BTreeMap<String, u32>,
}

impl Stats {
    fn second_of(&self, at: Instant) -> u64 {
        at.saturating_duration_since(self.started).as_secs()
    }

    fn push(&mut self, record: CallRecord) {
        self.calls_total = self.calls_total.saturating_add(1);
        let second = self.second_of(record.at);
        match self.seconds.back_mut() {
            Some(bucket) if bucket.second == second => {
                bucket.calls = bucket.calls.saturating_add(1);
                bucket.errors = bucket.errors.saturating_add(u32::from(!record.ok));
            }
            _ => self.seconds.push_back(SecondBucket {
                second,
                calls: 1,
                errors: u32::from(!record.ok),
            }),
        }
        while self
            .seconds
            .front()
            .is_some_and(|b| b.second + RATE_WINDOW_SECS <= second)
        {
            self.seconds.pop_front();
        }
        if self.calls.len() == CALL_WINDOW {
            self.calls.pop_front();
        }
        self.calls.push_back(record);
    }
}

static STATS: LazyLock<Mutex<Stats>> = LazyLock::new(|| {
    Mutex::new(Stats {
        started: Instant::now(),
        calls_total: 0,
        calls: VecDeque::with_capacity(CALL_WINDOW),
        seconds: VecDeque::new(),
        watcher_events: BTreeMap::new(),
    })
});

fn millis(elapsed: Duration) -> u32 {
    u32::try_from(elapsed.as_millis()).unwrap_or(u32::MAX)
}

/// The subcommand of a bd call (`list`, `update`, `dolt pull`, …),
/// without flags or ids, so calls group by what they do.
pub fn command_name(args: &[&str]) -> String {
    let words: Vec<&str> = args
        .iter()
        .take_while(|a| !a.starts_with('-'))
        .take(2)
        .copied()
        .collect();
    match words.as_slice() {
        [] => "bd".to_owned(),
        [first, second]
            if matches!(
                *first,
                "dolt" | "dep" | "gate" | "label" | "swarm" | "worktree" | "comments"
            ) =>
        {
            format!("{first} {second}")
        }
        [first, ..] => (*first).to_owned(),
    }
}

/// Record one finished bd call.
pub fn record_call(args: &[&str], elapsed: Duration, ok: bool) {
    let Ok(mut stats) = STATS.lock() else { return };
    stats.push(CallRecord {
        at: Instant::now(),
        millis: millis(elapsed),
        command: command_name(args),
        ok,
    });
}

/// Record one event the watcher emitted.
pub fn record_watcher_event(event: &str) {
    let Ok(mut stats) = STATS.lock() else { return };
    *stats.watcher_events.entry(event.to_owned()).or_insert(0) += 1;
}

/// Nearest-rank percentile of `sorted` (ascending); 0 when empty.
fn percentile(sorted: &[u32], pct: u32) -> u32 {
    if sorted.is_empty() {
        return 0;
    }
    let rank = (sorted.len() * pct as usize).div_ceil(100).max(1);
    sorted[rank.min(sorted.len()) - 1]
}

#[derive(Debug, Clone, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CommandStats {
    pub command: String,
    pub count: u32,
    pub p50_ms: u32,
    pub p95_ms: u32,
}

#[derive(Debug, Clone, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EventCount {
    pub event: String,
    pub count: u32,
}

/// Snapshot for the diagnostics window. Rates count every call of the
/// last 60 s;
/// percentiles cover the last [`CALL_WINDOW`] calls.
#[derive(Debug, Clone, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BdDiagnostics {
    pub uptime_secs: u32,
    pub calls_total: u32,
    pub calls_last_minute: u32,
    pub errors_last_minute: u32,
    pub window_size: u32,
    pub p50_ms: u32,
    pub p95_ms: u32,
    pub max_ms: u32,
    /// Busiest subcommands first.
    pub commands: Vec<CommandStats>,
    pub watcher_events: Vec<EventCount>,
}

fn snapshot_at(stats: &Stats, now: Instant) -> BdDiagnostics {
    let now_second = stats.second_of(now);
    let (calls_last_minute, errors_last_minute) = stats
        .seconds
        .iter()
        .filter(|b| b.second + RATE_WINDOW_SECS > now_second)
        .fold((0u32, 0u32), |(c, e), b| {
            (c.saturating_add(b.calls), e.saturating_add(b.errors))
        });

    let mut all: Vec<u32> = stats.calls.iter().map(|r| r.millis).collect();
    all.sort_unstable();

    let mut by_command: BTreeMap<&str, Vec<u32>> = BTreeMap::new();
    for record in &stats.calls {
        by_command
            .entry(record.command.as_str())
            .or_default()
            .push(record.millis);
    }
    let mut commands: Vec<CommandStats> = by_command
        .into_iter()
        .map(|(command, mut times)| {
            times.sort_unstable();
            CommandStats {
                command: command.to_owned(),
                count: u32::try_from(times.len()).unwrap_or(u32::MAX),
                p50_ms: percentile(&times, 50),
                p95_ms: percentile(&times, 95),
            }
        })
        .collect();
    commands.sort_by(|a, b| b.count.cmp(&a.count).then(a.command.cmp(&b.command)));

    BdDiagnostics {
        uptime_secs: u32::try_from(now.saturating_duration_since(stats.started).as_secs())
            .unwrap_or(u32::MAX),
        calls_total: stats.calls_total,
        calls_last_minute,
        errors_last_minute,
        window_size: u32::try_from(stats.calls.len()).unwrap_or(u32::MAX),
        p50_ms: percentile(&all, 50),
        p95_ms: percentile(&all, 95),
        max_ms: all.last().copied().unwrap_or(0),
        commands,
        watcher_events: stats
            .watcher_events
            .iter()
            .map(|(event, count)| EventCount {
                event: event.clone(),
                count: *count,
            })
            .collect(),
    }
}

/// Current statistics of bd calls and watcher events.
#[tauri::command]
pub fn bd_diagnostics() -> BdDiagnostics {
    match STATS.lock() {
        Ok(stats) => snapshot_at(&stats, Instant::now()),
        Err(poisoned) => snapshot_at(&poisoned.into_inner(), Instant::now()),
    }
}

/// Durations of `runs` back-to-back `bd --version` calls.
#[derive(Debug, Clone, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StartupCost {
    pub runs_ms: Vec<u32>,
    pub median_ms: u32,
}

/// Measure bd's process start cost: `bd --version` touches no
/// database, so its wall time is spawn + Go runtime start. `runs` is
/// clamped to 1–10.
#[tauri::command]
pub async fn bd_measure_startup(runs: u32) -> Result<StartupCost, BdError> {
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("/"));
    let mut runs_ms = Vec::new();
    for _ in 0..runs.clamp(1, 10) {
        let started = Instant::now();
        runner::run_bd(&["--version"], &cwd).await?;
        runs_ms.push(millis(started.elapsed()));
    }
    let mut sorted = runs_ms.clone();
    sorted.sort_unstable();
    Ok(StartupCost {
        median_ms: percentile(&sorted, 50),
        runs_ms,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stats_with(calls: &[(&str, u32, bool, u64)], now: Instant) -> Stats {
        let mut stats = Stats {
            started: now - Duration::from_secs(120),
            calls_total: 0,
            calls: VecDeque::new(),
            seconds: VecDeque::new(),
            watcher_events: BTreeMap::new(),
        };
        for (command, ms, ok, secs_ago) in calls {
            stats.push(CallRecord {
                at: now - Duration::from_secs(*secs_ago),
                millis: *ms,
                command: (*command).to_owned(),
                ok: *ok,
            });
        }
        stats
    }

    #[test]
    fn names_subcommands_without_flags_or_ids() {
        assert_eq!(command_name(&["list", "--json", "--all"]), "list");
        assert_eq!(command_name(&["update", "c-1", "--status", "x"]), "update");
        assert_eq!(command_name(&["dolt", "pull"]), "dolt pull");
        assert_eq!(command_name(&["gate", "list", "--json"]), "gate list");
        assert_eq!(command_name(&["--version"]), "bd");
        assert_eq!(command_name(&[]), "bd");
    }

    #[test]
    fn percentiles_use_nearest_rank() {
        assert_eq!(percentile(&[], 50), 0);
        assert_eq!(percentile(&[7], 95), 7);
        let ten: Vec<u32> = (1..=10).collect();
        assert_eq!(percentile(&ten, 50), 5);
        assert_eq!(percentile(&ten, 95), 10);
    }

    #[test]
    fn snapshot_counts_the_last_minute_and_groups_commands() {
        let now = Instant::now() + Duration::from_secs(600);
        let mut stats = stats_with(
            &[
                ("list", 100, true, 10),
                ("list", 300, true, 20),
                ("update", 50, false, 5),
                ("list", 900, true, 300),
            ],
            now,
        );
        stats.watcher_events.insert("beads-issue-updated".into(), 3);
        let snap = snapshot_at(&stats, now);
        assert_eq!(snap.calls_total, 4);
        assert_eq!(snap.calls_last_minute, 3);
        assert_eq!(snap.errors_last_minute, 1);
        assert_eq!(snap.window_size, 4);
        assert_eq!(snap.p50_ms, 100);
        assert_eq!(snap.max_ms, 900);
        assert_eq!(snap.uptime_secs, 120);
        assert_eq!(
            snap.commands[0],
            CommandStats {
                command: "list".into(),
                count: 3,
                p50_ms: 300,
                p95_ms: 900,
            }
        );
        assert_eq!(snap.commands[1].command, "update");
        assert_eq!(
            snap.watcher_events,
            vec![EventCount {
                event: "beads-issue-updated".into(),
                count: 3
            }]
        );
    }

    #[test]
    fn rates_count_every_call_of_the_minute_beyond_the_sample_window() {
        let now = Instant::now() + Duration::from_secs(600);
        let burst: Vec<(&str, u32, bool, u64)> = (0..700u64)
            .map(|i| ("list", 5, i % 7 != 0, 30 - i / 100))
            .collect();
        let snap = snapshot_at(&stats_with(&burst, now), now);
        assert_eq!(snap.calls_total, 700);
        assert_eq!(snap.window_size, 500);
        assert_eq!(snap.calls_last_minute, 700);
        assert_eq!(snap.errors_last_minute, 100);
    }

    #[test]
    fn records_calls_and_events_into_the_window() {
        let before = bd_diagnostics().calls_total;
        record_call(&["show", "c-1"], Duration::from_millis(12), true);
        record_watcher_event("beads-store-changed");
        let snap = bd_diagnostics();
        assert!(snap.calls_total > before);
        assert!(snap.commands.iter().any(|c| c.command == "show"));
        assert!(snap
            .watcher_events
            .iter()
            .any(|e| e.event == "beads-store-changed"));
    }
}
