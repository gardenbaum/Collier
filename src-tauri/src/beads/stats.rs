//! Runtime statistics of Collier's `bd` calls and watcher events for
//! the diagnostics window (Collier wave «Mensch und Agenten im Blick»,
//! package 5).
//!
//! Every `bd` invocation through the runner records its subcommand,
//! duration and outcome; the watcher records each event it emits.
//! Only the last [`CALL_WINDOW`] calls are kept, so the cost is a few
//! kilobytes whatever the session length. Nothing is written to disk.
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

struct Stats {
    started: Instant,
    calls_total: u32,
    calls: VecDeque<CallRecord>,
    watcher_events: BTreeMap<String, u32>,
}

static STATS: LazyLock<Mutex<Stats>> = LazyLock::new(|| {
    Mutex::new(Stats {
        started: Instant::now(),
        calls_total: 0,
        calls: VecDeque::with_capacity(CALL_WINDOW),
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
    stats.calls_total = stats.calls_total.saturating_add(1);
    if stats.calls.len() == CALL_WINDOW {
        stats.calls.pop_front();
    }
    stats.calls.push_back(CallRecord {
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

/// Snapshot for the diagnostics window. Rates count the last 60 s;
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
    let minute_ago = now.checked_sub(Duration::from_secs(60));
    let recent = |r: &&CallRecord| minute_ago.is_none_or(|t| r.at >= t);
    let calls_last_minute = stats.calls.iter().filter(recent).count();
    let errors_last_minute = stats.calls.iter().filter(recent).filter(|r| !r.ok).count();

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
        calls_last_minute: u32::try_from(calls_last_minute).unwrap_or(u32::MAX),
        errors_last_minute: u32::try_from(errors_last_minute).unwrap_or(u32::MAX),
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
            watcher_events: BTreeMap::new(),
        };
        for (command, ms, ok, secs_ago) in calls {
            stats.calls_total += 1;
            stats.calls.push_back(CallRecord {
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
