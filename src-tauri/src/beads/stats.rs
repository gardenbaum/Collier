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
//! Native-01 A05 (Collier-yhg) adds what one reconciliation costs:
//! the watcher records every full read, hash probe and probe fallback
//! with its read and diff time and batch size under a local sequence
//! number ([`record_reconcile`]); the runner records the stdout bytes
//! of every call and how many bd processes run at once. All of it is
//! bounded (the last [`CALL_WINDOW`] calls, the last
//! [`RECONCILE_WINDOW`] reconciliations) and holds no issue text,
//! argument values, paths or credentials: a call is reduced to its
//! subcommand name, a reconciliation to numbers. Reading the
//! statistics never starts a bd process.
//!
//! [`bd_measure_startup`] runs `bd --version` a few times in a row: it
//! does no database work, so its duration is close to bd's pure
//! process start cost — the number that decides whether a long-lived
//! `bd serve` would pay off.

use std::collections::{BTreeMap, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use specta::Type;

use super::runner;
use super::types::BdError;

/// Number of recent calls kept for rates and percentiles.
pub const CALL_WINDOW: usize = 500;

/// Number of recent reconciliations kept.
pub const RECONCILE_WINDOW: usize = 200;

/// Recent reconciliations the diagnostics window lists.
const RECENT_RECONCILES: usize = 20;

struct CallRecord {
    at: Instant,
    millis: u32,
    command: String,
    ok: bool,
    /// Bytes bd wrote to stdout (and stderr, on failure).
    bytes: u32,
}

/// How a reconciliation started.
#[derive(Debug, Clone, Copy, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ReconcileKind {
    /// A full `bd list` read diffed against the baseline.
    FullRead,
    /// A server-mode hash probe that found nothing new.
    HashProbe,
    /// A hash probe that failed, so the poll fell back to a full read.
    ProbeFallback,
    /// A read of the issues updated since the last full read, folded
    /// before the full read confirms it (Tempo-01 package 2).
    QuickRead,
    /// In server mode, only what the one moved table can change, in
    /// place of a full read (Tempo-02 package 3).
    TargetedRead,
}

/// What a reconciliation ended in.
#[derive(Debug, Clone, Copy, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ReconcileOutcome {
    /// The read established the baseline.
    Baseline,
    /// Changes were sent to the frontend.
    Changed,
    /// Nothing changed.
    Unchanged,
    /// The read failed; the baseline was kept.
    Failed,
}

/// One reconciliation, as numbers only.
#[derive(Debug, Clone, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReconcileSample {
    /// Local sequence number, unique within the app session.
    pub seq: u32,
    pub kind: ReconcileKind,
    pub outcome: ReconcileOutcome,
    pub read_ms: u32,
    pub diff_ms: u32,
    /// Created + updated + deleted issues in the batch.
    pub batch_size: u32,
    /// Issues in the read.
    pub issues: u32,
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
    reconciles: VecDeque<ReconcileSample>,
    reconcile_totals: BTreeMap<&'static str, u32>,
}

impl Stats {
    fn new(started: Instant) -> Self {
        Self {
            started,
            calls_total: 0,
            calls: VecDeque::with_capacity(CALL_WINDOW),
            seconds: VecDeque::new(),
            watcher_events: BTreeMap::new(),
            reconciles: VecDeque::with_capacity(RECONCILE_WINDOW),
            reconcile_totals: BTreeMap::new(),
        }
    }

    fn push_reconcile(&mut self, sample: ReconcileSample) {
        let kind = match sample.kind {
            ReconcileKind::FullRead => "fullReads",
            ReconcileKind::HashProbe => "hashProbes",
            ReconcileKind::ProbeFallback => "probeFallbacks",
            ReconcileKind::QuickRead => "quickReads",
            ReconcileKind::TargetedRead => "targetedReads",
        };
        *self.reconcile_totals.entry(kind).or_insert(0) += 1;
        if sample.outcome == ReconcileOutcome::Failed {
            *self.reconcile_totals.entry("failed").or_insert(0) += 1;
        }
        if self.reconciles.len() == RECONCILE_WINDOW {
            self.reconciles.pop_front();
        }
        self.reconciles.push_back(sample);
    }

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

static STATS: LazyLock<Mutex<Stats>> = LazyLock::new(|| Mutex::new(Stats::new(Instant::now())));

/// bd processes running right now, and the most seen at once.
static IN_FLIGHT: AtomicU32 = AtomicU32::new(0);
static PEAK_IN_FLIGHT: AtomicU32 = AtomicU32::new(0);

/// Reads that joined an identical read in flight instead of
/// starting a bd process (C02).
static SHARED_READS: AtomicU32 = AtomicU32::new(0);

/// Count one read served by a read already in flight.
pub fn record_shared_read() {
    SHARED_READS.fetch_add(1, Ordering::SeqCst);
}

/// Source of [`ReconcileSample::seq`].
static RECONCILE_SEQ: AtomicU64 = AtomicU64::new(0);

/// Counts a bd process as running until dropped.
pub struct InFlight(());

/// Mark one bd process as started; the guard marks it finished.
pub fn begin_call() -> InFlight {
    let now = IN_FLIGHT.fetch_add(1, Ordering::SeqCst) + 1;
    PEAK_IN_FLIGHT.fetch_max(now, Ordering::SeqCst);
    InFlight(())
}

impl Drop for InFlight {
    fn drop(&mut self) {
        IN_FLIGHT.fetch_sub(1, Ordering::SeqCst);
    }
}

/// The next reconciliation sequence number.
pub fn next_reconcile_seq() -> u32 {
    u32::try_from(RECONCILE_SEQ.fetch_add(1, Ordering::SeqCst) + 1).unwrap_or(u32::MAX)
}

/// Record one finished reconciliation.
pub fn record_reconcile(sample: ReconcileSample) {
    let Ok(mut stats) = STATS.lock() else { return };
    stats.push_reconcile(sample);
}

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

/// Record one finished bd call that returned `bytes` of output.
pub fn record_call(args: &[&str], elapsed: Duration, ok: bool, bytes: usize) {
    let Ok(mut stats) = STATS.lock() else { return };
    stats.push(CallRecord {
        at: Instant::now(),
        millis: millis(elapsed),
        command: command_name(args),
        ok,
        bytes: u32::try_from(bytes).unwrap_or(u32::MAX),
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

#[derive(Debug, Clone, Serialize, Type, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CommandStats {
    pub command: String,
    pub count: u32,
    pub p50_ms: u32,
    pub p95_ms: u32,
    /// Output bytes of this subcommand's calls in the sample window.
    pub bytes: f64,
}

/// Cost of the watcher's reconciliations.
#[derive(Debug, Clone, Serialize, Type, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReconcileStats {
    /// Session totals per kind.
    pub full_reads: u32,
    pub hash_probes: u32,
    pub probe_fallbacks: u32,
    pub quick_reads: u32,
    pub targeted_reads: u32,
    pub failed: u32,
    /// Percentiles over the last [`RECONCILE_WINDOW`] full reads.
    pub read_p50_ms: u32,
    pub read_p95_ms: u32,
    pub diff_p50_ms: u32,
    pub diff_p95_ms: u32,
    pub batch_p95: u32,
    pub batch_max: u32,
    /// The most recent reconciliations, newest first.
    pub recent: Vec<ReconcileSample>,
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
#[derive(Debug, Clone, Serialize, Type, PartialEq)]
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
    /// Output bytes of the calls in the sample window.
    pub bytes_window: f64,
    /// bd processes running at the moment of the snapshot.
    pub in_flight: u32,
    /// Most bd processes seen running at once this session.
    pub peak_in_flight: u32,
    /// Reads this session that joined an identical read in flight.
    pub shared_reads: u32,
    pub reconcile: ReconcileStats,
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

    let mut by_command: BTreeMap<&str, (Vec<u32>, f64)> = BTreeMap::new();
    for record in &stats.calls {
        let entry = by_command.entry(record.command.as_str()).or_default();
        entry.0.push(record.millis);
        entry.1 += f64::from(record.bytes);
    }
    let mut commands: Vec<CommandStats> = by_command
        .into_iter()
        .map(|(command, (mut times, bytes))| {
            times.sort_unstable();
            CommandStats {
                command: command.to_owned(),
                count: u32::try_from(times.len()).unwrap_or(u32::MAX),
                p50_ms: percentile(&times, 50),
                p95_ms: percentile(&times, 95),
                bytes,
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
        bytes_window: stats.calls.iter().map(|r| f64::from(r.bytes)).sum(),
        in_flight: IN_FLIGHT.load(Ordering::SeqCst),
        peak_in_flight: PEAK_IN_FLIGHT.load(Ordering::SeqCst),
        shared_reads: SHARED_READS.load(Ordering::SeqCst),
        reconcile: reconcile_stats(stats),
    }
}

fn reconcile_stats(stats: &Stats) -> ReconcileStats {
    let reads: Vec<&ReconcileSample> = stats
        .reconciles
        .iter()
        .filter(|r| r.kind == ReconcileKind::FullRead && r.outcome != ReconcileOutcome::Failed)
        .collect();
    let sorted = |f: fn(&ReconcileSample) -> u32| {
        let mut v: Vec<u32> = reads.iter().map(|r| f(r)).collect();
        v.sort_unstable();
        v
    };
    let read = sorted(|r| r.read_ms);
    let diff = sorted(|r| r.diff_ms);
    let batch = sorted(|r| r.batch_size);
    let total = |key: &str| stats.reconcile_totals.get(key).copied().unwrap_or(0);
    ReconcileStats {
        full_reads: total("fullReads"),
        hash_probes: total("hashProbes"),
        probe_fallbacks: total("probeFallbacks"),
        quick_reads: total("quickReads"),
        targeted_reads: total("targetedReads"),
        failed: total("failed"),
        read_p50_ms: percentile(&read, 50),
        read_p95_ms: percentile(&read, 95),
        diff_p50_ms: percentile(&diff, 50),
        diff_p95_ms: percentile(&diff, 95),
        batch_p95: percentile(&batch, 95),
        batch_max: batch.last().copied().unwrap_or(0),
        recent: stats
            .reconciles
            .iter()
            .rev()
            .take(RECENT_RECONCILES)
            .cloned()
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
        let mut stats = Stats::new(now - Duration::from_secs(120));
        for (command, ms, ok, secs_ago) in calls {
            stats.push(CallRecord {
                at: now - Duration::from_secs(*secs_ago),
                millis: *ms,
                command: (*command).to_owned(),
                ok: *ok,
                bytes: 100,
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
        stats.watcher_events.insert("batch:delta".into(), 3);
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
                bytes: 300.0,
            }
        );
        assert_eq!(snap.commands[1].command, "update");
        assert_eq!(
            snap.watcher_events,
            vec![EventCount {
                event: "batch:delta".into(),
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
        record_call(&["show", "c-1"], Duration::from_millis(12), true, 42);
        record_watcher_event("batch:store");
        let snap = bd_diagnostics();
        assert!(snap.calls_total > before);
        assert!(snap.commands.iter().any(|c| c.command == "show"));
        assert!(snap.watcher_events.iter().any(|e| e.event == "batch:store"));
    }

    fn sample(
        seq: u32,
        kind: ReconcileKind,
        outcome: ReconcileOutcome,
        ms: u32,
        batch: u32,
    ) -> ReconcileSample {
        ReconcileSample {
            seq,
            kind,
            outcome,
            read_ms: ms,
            diff_ms: ms / 10,
            batch_size: batch,
            issues: 10_000,
        }
    }

    /// An empty window reports zeros, not garbage.
    #[test]
    fn empty_reconcile_window_is_all_zero() {
        let stats = Stats::new(Instant::now());
        let r = reconcile_stats(&stats);
        assert_eq!((r.full_reads, r.read_p95_ms, r.batch_max), (0, 0, 0));
        assert!(r.recent.is_empty());
    }

    /// More than the window: totals stay exact, the history stays
    /// bounded, probes and failures don't skew read percentiles.
    #[test]
    fn reconcile_history_is_bounded_and_totals_are_exact() {
        let mut stats = Stats::new(Instant::now());
        for i in 0..600u32 {
            let (kind, outcome) = match i % 4 {
                0 => (ReconcileKind::HashProbe, ReconcileOutcome::Unchanged),
                1 => (ReconcileKind::ProbeFallback, ReconcileOutcome::Failed),
                _ => (ReconcileKind::FullRead, ReconcileOutcome::Changed),
            };
            stats.push_reconcile(sample(i + 1, kind, outcome, 100 + i % 50, i % 500));
        }
        assert_eq!(stats.reconciles.len(), RECONCILE_WINDOW);
        let r = reconcile_stats(&stats);
        assert_eq!(r.full_reads, 300);
        assert_eq!(r.hash_probes, 150);
        assert_eq!(r.probe_fallbacks, 150);
        assert_eq!(r.failed, 150);
        assert!(r.read_p50_ms >= 100 && r.read_p95_ms <= 149);
        assert_eq!(r.recent.len(), RECENT_RECONCILES);
        assert_eq!(r.recent[0].seq, 600, "newest first");
    }

    /// More than 500 calls with a simulated clock: the call window
    /// keeps its size and bytes add up over it.
    #[test]
    fn call_window_overflows_without_growing() {
        let now = Instant::now() + Duration::from_secs(600);
        let calls: Vec<(&str, u32, bool, u64)> =
            (0..550u64).map(|_| ("list", 3, true, 1)).collect();
        let snap = snapshot_at(&stats_with(&calls, now), now);
        assert_eq!(snap.window_size, 500);
        assert!((snap.bytes_window - 50_000.0).abs() < f64::EPSILON);
    }

    #[test]
    fn in_flight_guard_counts_running_processes() {
        let a = begin_call();
        let b = begin_call();
        assert!(IN_FLIGHT.load(Ordering::SeqCst) >= 2);
        assert!(PEAK_IN_FLIGHT.load(Ordering::SeqCst) >= 2);
        drop((a, b));
        assert!(next_reconcile_seq() < next_reconcile_seq());
    }
}
