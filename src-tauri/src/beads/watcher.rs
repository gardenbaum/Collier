//! Beads directory filesystem watcher.
//!
//! Watches `<repo>/.beads/` for bd's change signals (`last-touched`,
//! any `*.jsonl` export, a new root in an embedded Dolt manifest),
//! re-reads the issues via
//! `bd list --all --json`, diffs them against a baseline and emits
//! targeted Tauri events so the React layer can patch its TanStack
//! Query cache in-place (no broad `['beads']` invalidation, no
//! full-list re-render). See `docs/specs/m4-realtime-sync.md` (R10).
//!
//! Workspaces backed by a Dolt SQL server (bd server mode) are also
//! polled, because writes from other clients never touch the local
//! `.beads/` directory. A poll compares Dolt table hashes and re-reads
//! only when one moved; see [`crate::beads::remote_poll`].
//!
//! Event surface:
//!
//! | Event                  | Payload                                | When                                |
//! | ---------------------- | -------------------------------------- | ----------------------------------- |
//! | `beads-data-reset`     | `{ repo_path, issues }`                | Baseline established (attach).      |
//! | `beads-issue-created`  | `{ repo_path, issue }`                 | New ID in JSONL.                    |
//! | `beads-issue-updated`  | `{ repo_path, issue }`                 | Existing ID with a changed payload. |
//! | `beads-issue-deleted`  | `{ repo_path, issue_id }`              | ID vanished from JSONL.             |
//! | `beads-store-changed`  | `{ repo_path }`                        | Dolt write the list doesn't show.   |
//!
//! `beads-store-changed` covers writes that `bd list --all` can't
//! see, e.g. gates (hidden from it) or comment edits: the embedded
//! Dolt store committed, but the re-read diffs empty.
//!
//! Baseline invariant: the diff baseline is never newer than what the
//! React cache holds, otherwise a write that lands between the
//! frontend's own `bd list` and the baseline read diffs as "no
//! change" and is lost for good (the r10 E2E flake, Collier-dc0).
//! The baseline therefore only ever comes from a read whose result
//! is pushed to the frontend: the first read after attach ships the
//! whole list as `beads-data-reset` (the React side writes it into
//! its list caches), every later read ships its diff as targeted
//! `beads-issue-*` events. All reads of one watcher run strictly one
//! after another ([`Refresher`]), so they fold into the baseline in
//! the order they were taken.

use std::collections::HashMap;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_mini::{
    new_debouncer, DebounceEventResult, DebouncedEvent, DebouncedEventBatch, Debouncer,
};
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::beads::{remote_poll, stats, storage, Issue};

/// Emitted once per watcher, by the read that establishes its
/// baseline. Carries the full issue list so the React side can
/// overwrite its list caches with exactly the state the next diff
/// is computed against (see the module docs for why).
#[derive(Debug, Clone, Serialize)]
pub struct BeadsDataResetPayload {
    pub repo_path: String,
    pub issues: Vec<Issue>,
}

/// Per-issue targeted event payload. `issue` carries the full
/// parsed `Issue` so the React side can populate list + show caches
/// without an extra round trip to Rust.
#[derive(Debug, Clone, Serialize)]
pub struct BeadsIssuePayload {
    pub repo_path: String,
    pub issue: Issue,
}

/// Payload for `beads-issue-deleted`. We only ship the ID because
/// the React side needs to drop the cached entry — the full Issue
/// would just be discarded.
#[derive(Debug, Clone, Serialize)]
pub struct BeadsIssueDeletedPayload {
    pub repo_path: String,
    pub issue_id: String,
}

/// Payload for `beads-store-changed`: the workspace's store took a
/// write that left the issue list unchanged.
#[derive(Debug, Clone, Serialize)]
pub struct BeadsStoreChangedPayload {
    pub repo_path: String,
}

/// One entry in the diff result computed by
/// [`diff_snapshot`] against the current `.beads/issues.jsonl`.
#[derive(Debug, Clone, PartialEq)]
pub enum IssueChange {
    /// ID present in the new read but not in the baseline.
    Created(Issue),
    /// ID present in both, but the parsed `Issue` changed.
    Updated(Issue),
    /// ID present in the baseline but absent from the new read.
    Deleted(Issue),
}

/// In-memory baseline of every issue ID the watcher has seen for
/// the active repo. Cloned cheaply via `Arc` so the watcher
/// callback can grab a handle at thread start and the debouncer
/// thread can keep diffing without holding the parent's lock.
#[derive(Debug, Clone)]
pub struct WatcherSnapshot {
    inner: Arc<Mutex<HashMap<String, Issue>>>,
}

impl WatcherSnapshot {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// True iff we have ever seeded the baseline with at least one
    /// issue. Used by the watcher to decide between the
    /// `beads-data-reset` event (no baseline) and the targeted
    /// per-issue events (baseline established).
    pub fn is_seeded(&self) -> bool {
        // Even an empty JSONL is a valid baseline — the test for
        // "have we ever diff'd this repo" is "did we ever take the
        // lock to write". An empty hashmap is still seeded.
        self.inner
            .lock()
            .map(|g| g.contains_key("__seeded__"))
            .unwrap_or(false)
    }

    /// Replace the baseline wholesale. Used by the watcher on the
    /// first observation of a repo, after computing the diff for
    /// the very first read.
    fn seed(&self, issues: &[Issue]) {
        let mut g = self.inner.lock().expect("watcher snapshot poisoned");
        g.clear();
        g.insert("__seeded__".to_string(), empty_seed_issue());
        for issue in issues {
            g.insert(issue.id.clone(), issue.clone());
        }
    }

    /// Diff `new_issues` against the baseline and update the
    /// baseline to match. Returns one [`IssueChange`] per affected
    /// ID. The caller is responsible for emitting the Tauri events.
    ///
    /// The diff is intentionally conservative: if anything in the
    /// parsed `Issue` changes (including `updated_at`, `status`,
    /// `priority`, etc.) we emit `Updated`. We do NOT try to be
    /// clever about field-level diffs — the React side replaces the
    /// whole cached row anyway.
    fn diff_and_update(&self, new_issues: &[Issue]) -> Vec<IssueChange> {
        let mut g = self.inner.lock().expect("watcher snapshot poisoned");
        let mut changes = Vec::new();

        for new_issue in new_issues {
            match g.get(&new_issue.id) {
                None => {
                    changes.push(IssueChange::Created(new_issue.clone()));
                }
                Some(old) if old != new_issue => {
                    changes.push(IssueChange::Updated(new_issue.clone()));
                }
                Some(_) => {
                    // No change.
                }
            }
        }

        // Anything in the baseline that's NOT in the new read is a
        // deletion. We snapshot the baseline first because we can't
        // mutate `g` while iterating it for the "missing" check.
        let new_ids: std::collections::HashSet<&str> =
            new_issues.iter().map(|i| i.id.as_str()).collect();
        let baseline_ids: Vec<String> = g
            .keys()
            .filter(|k| k.as_str() != "__seeded__")
            .filter(|k| !new_ids.contains(k.as_str()))
            .cloned()
            .collect();
        for id in baseline_ids {
            if let Some(old) = g.remove(&id) {
                changes.push(IssueChange::Deleted(old));
            }
        }

        // Update baseline to match the new read.
        g.retain(|k, _| k == "__seeded__");
        for issue in new_issues {
            g.insert(issue.id.clone(), issue.clone());
        }

        changes
    }

    /// Number of issues currently in the baseline (excludes the
    /// sentinel `__seeded__` entry). Used for diagnostics.
    #[allow(dead_code)]
    pub fn len(&self) -> usize {
        self.inner
            .lock()
            .map(|g| g.len().saturating_sub(1))
            .unwrap_or(0)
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

/// Sentinel placeholder used purely so `is_seeded()` can use a
/// single `contains_key` check rather than a separate `bool`. The
/// `Issue` body is meaningless — we never compare it against
/// anything.
fn empty_seed_issue() -> Issue {
    // `id` / `title` / `status` / `priority` / `created_at` are
    // overridden explicitly so the sentinel is self-documenting at
    // the call site; the remaining 13 fields (the canonical empty
    // defaults) come from `Issue::empty()`.
    use crate::beads::{IssuePriority, ISSUE_STATUS_OPEN};
    Issue {
        id: "__seeded__".to_string(),
        title: String::new(),
        status: ISSUE_STATUS_OPEN.to_string(),
        priority: IssuePriority::P4,
        created_at: chrono::DateTime::<chrono::Utc>::from_timestamp(0, 0)
            .unwrap_or_else(chrono::Utc::now),
        ..Issue::empty()
    }
}

/// Compute the per-issue diff between an existing baseline
/// (`baseline`) and a fresh JSONL read (`new_issues`). Pure
/// function — extracted so the bulk of the logic is unit-testable
/// without spinning up a `notify` watcher.
///
/// On the very first call (empty baseline + `seed` flag), the
/// baseline is seeded with every issue in `new_issues` and the
/// returned `Vec` is empty (the caller emits `beads-data-reset`
/// instead of per-issue events). On subsequent calls, every
/// created/updated/deleted ID is returned.
pub fn diff_snapshot(baseline: &WatcherSnapshot, new_issues: &[Issue]) -> Vec<IssueChange> {
    if !baseline.is_seeded() {
        baseline.seed(new_issues);
        return Vec::new();
    }
    baseline.diff_and_update(new_issues)
}

/// Owns the background `notify` thread for the lifetime of the app.
///
/// Dropping the handle stops the watcher and joins its background
/// thread; Tauri's managed state guarantees this happens on app
/// exit.
pub struct WatcherHandle {
    _debouncer: Debouncer<RecommendedWatcher>,
    snapshot: WatcherSnapshot,
    repo_path: PathBuf,
    /// Set on drop so pending re-reads and the server-mode poll stop.
    stopped: Arc<AtomicBool>,
    /// False for the placeholder handle returned while `.beads/` is
    /// missing; the retry task must be able to replace it.
    live: bool,
}

impl WatcherHandle {
    #[allow(dead_code)] // exposed for future WatcherState::current_repo_path callers
    pub fn repo_path(&self) -> &PathBuf {
        &self.repo_path
    }

    /// Snapshot accessor so tests / future commands can inspect the
    /// current baseline (e.g. "how many issues does the watcher
    /// know about?").
    #[allow(dead_code)]
    pub fn snapshot(&self) -> &WatcherSnapshot {
        &self.snapshot
    }

    /// Explicitly stop the watcher. The inner debouncer is dropped
    /// via `self`-consumption, which joins its background thread —
    /// same effect as letting the value go out of scope, but
    /// spelled out for the replacement code path in
    /// `WatcherState::attach`.
    pub fn stop(self) {
        drop(self);
    }
}

impl Drop for WatcherHandle {
    fn drop(&mut self) {
        self.stopped.store(true, Ordering::SeqCst);
        log::info!("Stopping beads watcher for {}", self.repo_path.display());
    }
}

/// Holds the live `WatcherHandle` so `attach_watch_repo` can swap
/// it when the active repo changes. Stored in Tauri's managed
/// state; managed by `attach()` only.
#[derive(Clone)]
pub struct WatcherState {
    inner: Arc<Mutex<Option<WatcherHandle>>>,
}

impl WatcherState {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(None)),
        }
    }

    /// Attach a watcher for `repo_path`, replacing any existing
    /// one (the old handle is dropped, stopping its background
    /// thread). If `<repo>/.beads/` does not exist yet, schedules
    /// a 2-second poll that re-attaches once the directory
    /// appears (covers the `bd init` flow after the watcher was
    /// started).
    pub fn attach(&self, app: AppHandle, repo_path: PathBuf) -> Result<(), String> {
        // Re-attaching to the repo a live watcher already covers is a
        // no-op. Replacing it would drop its baseline and lose any
        // change that lands between stopping the old watch and seeding
        // the new one (Collier-8pe: the frontend re-sends the same path
        // on remounts). Paths are compared verbatim because events
        // carry this exact string and the frontend filters on it.
        if self.has_live_watcher_for(&repo_path) {
            log::debug!(
                "beads watcher already attached to {}, keeping it",
                repo_path.display()
            );
            return Ok(());
        }
        let new_handle = spawn_watcher(app, repo_path, self.clone())?;
        let mut guard = self.inner.lock().expect("watcher mutex poisoned");
        if let Some(old) = guard.take() {
            // Diagnostics for Collier-8pe: a replacement drops the old
            // baseline and any event that lands between stop and the
            // new watch, so make every (re)attach visible in the log.
            log::info!(
                "beads watcher attach: {} (replacing {})",
                new_handle.repo_path.display(),
                old.repo_path.display()
            );
            old.stop();
        } else {
            log::info!("beads watcher attach: {}", new_handle.repo_path.display());
        }
        *guard = Some(new_handle);
        Ok(())
    }

    fn has_live_watcher_for(&self, repo_path: &Path) -> bool {
        self.inner
            .lock()
            .ok()
            .and_then(|g| {
                g.as_ref()
                    .map(|h| h.live && h.repo_path.as_os_str() == repo_path.as_os_str())
            })
            .unwrap_or(false)
    }

    #[allow(dead_code)] // exposed for future use by the React attach flow
    pub fn current_repo_path(&self) -> Option<PathBuf> {
        self.inner
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|h| h.repo_path.clone()))
    }
}

impl Default for WatcherState {
    fn default() -> Self {
        Self::new()
    }
}

/// Build a watcher on `<repo>/.beads/` and emit targeted Tauri
/// events on every change to a `*.jsonl` file (debounced 250 ms).
///
/// The returned `WatcherHandle` should be stored via
/// `WatcherState::attach` (Tauri's managed state) so it can be
/// replaced when the active repo changes.
///
/// If `.beads/` does not exist, returns a no-op handle and
/// schedules a background task that re-runs `attach` once the
/// directory appears.
pub fn spawn_watcher(
    app: AppHandle,
    repo_path: PathBuf,
    state: WatcherState,
) -> Result<WatcherHandle, String> {
    let watch_dir = repo_path.join(".beads");
    if !watch_dir.exists() {
        log::warn!(
            "Beads directory does not exist, watcher not started: {}",
            watch_dir.display()
        );
        schedule_retry(app, repo_path.clone(), state);
        return Ok(WatcherHandle {
            _debouncer: build_noop_debouncer(),
            snapshot: WatcherSnapshot::new(),
            repo_path,
            stopped: Arc::new(AtomicBool::new(false)),
            live: false,
        });
    }

    let snapshot = WatcherSnapshot::new();
    let stopped = Arc::new(AtomicBool::new(false));
    let refresher = Refresher::new(
        app.clone(),
        repo_path.clone(),
        snapshot.clone(),
        Arc::clone(&stopped),
        read_via_bd(),
    );
    let debouncer = watch_beads_dir(&watch_dir, refresher.clone())?;

    log::info!("Watching beads directory: {}", watch_dir.display());

    // Establish the baseline now rather than on the first change, so
    // that change already takes the targeted path. The watch is live
    // before this read starts, so a write that lands meanwhile still
    // produces a change tick, which the refresher runs after this read.
    refresher.request(ChangeSignal::Touched);

    if is_remote_dolt_workspace(&repo_path) {
        spawn_remote_poll(refresher);
    }

    Ok(WatcherHandle {
        _debouncer: debouncer,
        snapshot,
        repo_path,
        stopped,
        live: true,
    })
}

/// Watch `watch_dir` (a workspace's `.beads/`) and run `refresher`
/// for every debounced batch that carries a bd change signal.
fn watch_beads_dir<S: EventSink>(
    watch_dir: &Path,
    refresher: Refresher<S>,
) -> Result<Debouncer<RecommendedWatcher>, String> {
    let mut manifests = ManifestCache::new();
    let mut debouncer = new_debouncer(
        Duration::from_millis(250),
        move |result: DebounceEventResult| match result {
            Ok(events) => match batch_signal(&events, &mut manifests) {
                ChangeSignal::None => {}
                signal => refresher.request(signal),
            },
            Err(e) => log::error!("beads watcher error: {e:?}"),
        },
    )
    .map_err(|e| format!("failed to create beads watcher: {e}"))?;

    debouncer
        .watcher()
        .watch(watch_dir, RecursiveMode::Recursive)
        .map_err(|e| format!("failed to watch {}: {e}", watch_dir.display()))?;
    Ok(debouncer)
}

/// True when the workspace's issues live on a Dolt SQL server rather
/// than in the local embedded store (see [`storage::read_storage`]).
fn is_remote_dolt_workspace(repo_path: &Path) -> bool {
    storage::read_storage(repo_path).is_server()
}

/// Poll a server-mode workspace (see [`remote_poll`]). The re-reads
/// go through the watcher's [`Refresher`], so a remote change produces
/// the same targeted events as a local one, and a poll that finds
/// nothing new stays silent. Exits once the owning `WatcherHandle` is
/// dropped (repo switch or app exit).
fn spawn_remote_poll<S: EventSink>(refresher: Refresher<S>) {
    log::info!(
        "Dolt server workspace detected, polling table hashes: {}",
        refresher.inner.repo_path_str
    );
    tauri::async_runtime::spawn(async move {
        let mut watch = remote_poll::HashWatch::new(std::time::Instant::now());
        let mut tables = 0;
        loop {
            remote_poll::wait_for_next_poll().await;
            if refresher.is_stopped() {
                return;
            }
            let probe_started = Instant::now();
            let probe = probe_table_hashes(&refresher.inner.repo_path, &mut tables).await;
            let probe_ms = elapsed_ms(probe_started);
            let kind = if probe.is_some() {
                stats::ReconcileKind::HashProbe
            } else {
                stats::ReconcileKind::ProbeFallback
            };
            let action = watch.on_probe(probe, std::time::Instant::now());
            // Probes that lead to a read are counted with that read;
            // here only the probe itself.
            stats::record_reconcile(stats::ReconcileSample {
                seq: stats::next_reconcile_seq(),
                kind,
                outcome: stats::ReconcileOutcome::Unchanged,
                read_ms: probe_ms,
                diff_ms: 0,
                batch_size: 0,
                issues: 0,
            });
            match action {
                // The read after a moved hash failed: the hashes are
                // already acknowledged, so retry the read here.
                remote_poll::PollAction::Idle if refresher.last_read_failed() => {
                    refresher.request(ChangeSignal::Touched)
                }
                remote_poll::PollAction::Idle => {}
                remote_poll::PollAction::Reread => refresher.request(ChangeSignal::Touched),
                remote_poll::PollAction::StoreWrite => refresher.request(ChangeSignal::StoreWrite),
            }
        }
    });
}

/// Ask the server for the hashes of the polled tables, as one
/// comparable string. `tables` indexes [`remote_poll::table_sets`]:
/// the widest set that worked so far. `None` when no set works (e.g.
/// a bd without `bd sql`); the poll then re-reads every time.
async fn probe_table_hashes(repo_path: &Path, tables: &mut usize) -> Option<String> {
    let sets = remote_poll::table_sets();
    while let Some(set) = sets.get(*tables) {
        let query = remote_poll::hash_query(set);
        match crate::beads::runner::run_bd(&["sql", "--json", &query], repo_path).await {
            Ok(crate::beads::runner::BdOutput::Json { value }) => return Some(value.to_string()),
            Ok(crate::beads::runner::BdOutput::Text { .. }) | Err(_) => {
                log::debug!(
                    "beads watcher: hash probe over {set:?} failed for {}",
                    repo_path.display()
                );
                *tables += 1;
            }
        }
    }
    // Retry the widest set later: the server may have been down.
    *tables = 0;
    None
}

/// Destination of the watcher's events: the app's event bus in
/// production, a recorder in tests.
trait EventSink: Clone + Send + Sync + 'static {
    fn send<P: Serialize + Clone>(&self, event: &str, payload: P);
}

impl EventSink for AppHandle {
    fn send<P: Serialize + Clone>(&self, event: &str, payload: P) {
        super::stats::record_watcher_event(event);
        if let Err(e) = self.emit(event, payload) {
            log::warn!("Failed to emit {event}: {e}");
        }
    }
}

/// Runs a watcher's re-reads (`bd list`) strictly one at a time. A
/// request that arrives while a read is in flight schedules exactly one
/// more read after it, so a burst of change ticks costs at most two
/// reads. Overlapping reads could finish out of order and roll the
/// baseline, and the frontend with it, back to the older state.
#[derive(Clone)]
struct Refresher<S: EventSink> {
    inner: Arc<RefresherInner<S>>,
}

/// One full read of a workspace's issues; `None` when it failed.
type IssueRead = Pin<Box<dyn Future<Output = Option<Vec<Issue>>> + Send>>;

/// How a [`Refresher`] reads the workspace: [`read_via_bd`] in
/// production, a scripted reader in tests.
type ReadFn = Box<dyn Fn(PathBuf) -> IssueRead + Send + Sync>;

fn read_via_bd() -> ReadFn {
    Box::new(|repo_path| Box::pin(async move { read_issues_via_bd(&repo_path).await }))
}

struct RefresherInner<S: EventSink> {
    sink: S,
    read: ReadFn,
    repo_path: PathBuf,
    repo_path_str: String,
    snapshot: WatcherSnapshot,
    /// Set when the owning `WatcherHandle` is dropped.
    stopped: Arc<AtomicBool>,
    queue: Mutex<RefreshQueue>,
    /// The last read failed (e.g. the Dolt server was unreachable).
    /// The server poll then reads again even if no hash moved.
    last_read_failed: AtomicBool,
}

#[derive(Default)]
struct RefreshQueue {
    running: bool,
    pending: bool,
    /// A store write was signalled since the last read started.
    store_write: bool,
}

impl<S: EventSink> Refresher<S> {
    fn new(
        sink: S,
        repo_path: PathBuf,
        snapshot: WatcherSnapshot,
        stopped: Arc<AtomicBool>,
        read: ReadFn,
    ) -> Self {
        let repo_path_str = repo_path.to_string_lossy().to_string();
        Self {
            inner: Arc::new(RefresherInner {
                sink,
                read,
                repo_path,
                repo_path_str,
                snapshot,
                stopped,
                queue: Mutex::new(RefreshQueue::default()),
                last_read_failed: AtomicBool::new(false),
            }),
        }
    }

    fn is_stopped(&self) -> bool {
        self.inner.stopped.load(Ordering::SeqCst)
    }

    /// Whether the last finished read failed and should be retried.
    fn last_read_failed(&self) -> bool {
        self.inner.last_read_failed.load(Ordering::SeqCst)
    }

    /// Re-read the workspace as soon as no other read is in flight.
    /// A [`ChangeSignal::StoreWrite`] is reported as
    /// `beads-store-changed` by the next read if it diffs empty.
    fn request(&self, signal: ChangeSignal) {
        if self.is_stopped() {
            return;
        }
        let mut queue = self.inner.lock_queue();
        queue.store_write |= signal == ChangeSignal::StoreWrite;
        if queue.running {
            queue.pending = true;
            return;
        }
        queue.running = true;
        drop(queue);
        let inner = Arc::clone(&self.inner);
        tauri::async_runtime::spawn(async move { inner.run().await });
    }
}

impl<S: EventSink> RefresherInner<S> {
    fn lock_queue(&self) -> std::sync::MutexGuard<'_, RefreshQueue> {
        self.queue.lock().expect("refresh queue poisoned")
    }

    async fn run(&self) {
        loop {
            // Taken before the read, so a write signalled during it is
            // reported by the read it queues.
            let store_write = std::mem::take(&mut self.lock_queue().store_write);
            // A failed read must not be diffed as "every issue was
            // deleted"; keep the baseline and wait for the next request.
            let seq = stats::next_reconcile_seq();
            let read_started = Instant::now();
            let issues = (self.read)(self.repo_path.clone()).await;
            let read_ms = elapsed_ms(read_started);
            self.last_read_failed
                .store(issues.is_none(), Ordering::SeqCst);
            if !self.stopped.load(Ordering::SeqCst) {
                let folded = match issues {
                    Some(issues) => self.fold(issues),
                    None => Folded::failed(),
                };
                stats::record_reconcile(stats::ReconcileSample {
                    seq,
                    kind: stats::ReconcileKind::FullRead,
                    outcome: folded.outcome,
                    read_ms,
                    diff_ms: folded.diff_ms,
                    batch_size: folded.batch_size,
                    issues: folded.issues,
                });
                let emitted = folded.emitted();
                if store_write && !emitted {
                    log::debug!(
                        "beads watcher: store write without an issue-list change for {}",
                        self.repo_path_str
                    );
                    self.sink.send(
                        "beads-store-changed",
                        BeadsStoreChangedPayload {
                            repo_path: self.repo_path_str.clone(),
                        },
                    );
                }
            }
            let mut queue = self.lock_queue();
            if !queue.pending || self.stopped.load(Ordering::SeqCst) {
                queue.running = false;
                return;
            }
            queue.pending = false;
        }
    }

    /// Fold one full read into the baseline and push it to the
    /// frontend: the whole list when it establishes the baseline, the
    /// per-issue diff afterwards (see the module docs for why).
    /// Reports what it did, for the diagnostics.
    fn fold(&self, issues: Vec<Issue>) -> Folded {
        let repo_path = &self.repo_path_str;
        let count = u32::try_from(issues.len()).unwrap_or(u32::MAX);
        let diff_started = Instant::now();
        if !self.snapshot.is_seeded() {
            self.snapshot.seed(&issues);
            log::info!(
                "beads watcher baseline for {repo_path}: {} issues",
                issues.len()
            );
            self.sink.send(
                "beads-data-reset",
                BeadsDataResetPayload {
                    repo_path: repo_path.clone(),
                    issues,
                },
            );
            return Folded {
                outcome: stats::ReconcileOutcome::Baseline,
                diff_ms: elapsed_ms(diff_started),
                batch_size: count,
                issues: count,
            };
        }
        let changes = diff_snapshot(&self.snapshot, &issues);
        let diff_ms = elapsed_ms(diff_started);
        if changes.is_empty() {
            log::debug!("beads watcher read for {repo_path}: no change against the baseline");
            return Folded {
                outcome: stats::ReconcileOutcome::Unchanged,
                diff_ms,
                batch_size: 0,
                issues: count,
            };
        }
        let batch_size = u32::try_from(changes.len()).unwrap_or(u32::MAX);
        log::debug!(
            "beads watcher read for {repo_path}: {} changed issues",
            changes.len()
        );
        emit_issue_changes(&self.sink, repo_path, changes);
        Folded {
            outcome: stats::ReconcileOutcome::Changed,
            diff_ms,
            batch_size,
            issues: count,
        }
    }
}

/// What one [`RefresherInner::fold`] did, for the diagnostics.
struct Folded {
    outcome: stats::ReconcileOutcome,
    diff_ms: u32,
    batch_size: u32,
    issues: u32,
}

impl Folded {
    fn failed() -> Self {
        Self {
            outcome: stats::ReconcileOutcome::Failed,
            diff_ms: 0,
            batch_size: 0,
            issues: 0,
        }
    }

    /// Whether the fold sent anything to the frontend.
    fn emitted(&self) -> bool {
        matches!(
            self.outcome,
            stats::ReconcileOutcome::Baseline | stats::ReconcileOutcome::Changed
        )
    }
}

fn elapsed_ms(since: Instant) -> u32 {
    u32::try_from(since.elapsed().as_millis()).unwrap_or(u32::MAX)
}

/// Emit one targeted event per issue change.
fn emit_issue_changes<S: EventSink>(sink: &S, repo_path_str: &str, changes: Vec<IssueChange>) {
    for change in changes {
        match change {
            IssueChange::Created(issue) => sink.send(
                "beads-issue-created",
                BeadsIssuePayload {
                    repo_path: repo_path_str.to_string(),
                    issue,
                },
            ),
            IssueChange::Updated(issue) => sink.send(
                "beads-issue-updated",
                BeadsIssuePayload {
                    repo_path: repo_path_str.to_string(),
                    issue,
                },
            ),
            IssueChange::Deleted(issue) => sink.send(
                "beads-issue-deleted",
                BeadsIssueDeletedPayload {
                    repo_path: repo_path_str.to_string(),
                    issue_id: issue.id,
                },
            ),
        }
    }
}

/// Read the canonical issue list for `repo_path` via `bd list --all
/// --json`. This is the source of truth for the watcher's diff
/// stage on Dolt-backed workspaces (bd 1.0.x's default since 1.0).
///
/// Why we don't trust `.beads/issues.jsonl` here: bd only rewrites
/// the JSONL export lazily — on `bd create`, on explicit `bd
/// export`, and at the end of `bd sync`. A bare `bd update
/// --status=…` mutates the Dolt store (which notify WILL detect
/// because `.beads/last-touched` + `.beads/embeddeddolt/...` are
/// touched) but the JSONL file's mtime and content stay frozen,
/// so `read_jsonl` returns the pre-update payload and the diff
/// against the baseline is empty. We discovered this empirically
/// while debugging r10 flakiness on PR #13 (e2e run 28186532811
/// reported `row e2e-workspace-5nw status never reflected external
/// bd update within 3000ms` for the very first mutation after
/// attach).
///
/// Trade-off: this costs a subprocess + ~100 ms per change tick
/// instead of an in-process file read (~10 ms). That's well within
/// the 1 s end-to-end budget, and the React list query already
/// runs the same `bd list --all --json` command when the cache is
/// stale, so the OS page cache + Dolt connection pool are warm by
/// the time the watcher fires its diff. Returns `None` on any error:
/// callers skip the diff for that tick, because diffing an empty read
/// against the baseline would report every issue as deleted (a real
/// risk with a flaky network link to a Dolt server).
async fn read_issues_via_bd(repo_path: &Path) -> Option<Vec<Issue>> {
    match crate::beads::runner::run_bd(&crate::beads::list::FULL_LIST_ARGV, repo_path).await {
        Ok(crate::beads::runner::BdOutput::Json { value }) => {
            match crate::beads::envelope::extract_issues(value) {
                Ok(issues) => Some(issues),
                Err(e) => {
                    log::warn!(
                        "read_issues_via_bd: parse failed for {}: {e:?}",
                        repo_path.display()
                    );
                    None
                }
            }
        }
        Ok(crate::beads::runner::BdOutput::Text { value }) => {
            log::warn!(
                "read_issues_via_bd: expected JSON, got text for {}: {}",
                repo_path.display(),
                value.chars().take(200).collect::<String>()
            );
            None
        }
        Err(e) => {
            log::warn!(
                "read_issues_via_bd: bd list failed for {}: {e:?}",
                repo_path.display()
            );
            None
        }
    }
}

/// Spawn a tokio task that polls `<repo>/.beads/` every 2 s and,
/// on the first success, replaces the noop watcher with a real
/// one. Exits early if `state` no longer holds a noop handle for
/// `repo_path` (e.g. the user selected a different repo in the
/// meantime).
fn schedule_retry(app: AppHandle, repo_path: PathBuf, state: WatcherState) {
    // `tokio::spawn` panics with "there is no reactor running"
    // when called from a thread that wasn't started by the global
    // tokio official Tauri 2 helper is `tauri::async_runtime::spawn`
    // — it dispatches onto Tauri's runtime regardless of caller
    // context. Inside the spawned task, `tokio::time::interval`
    // works because Tauri's runtime IS a tokio runtime.
    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(2));
        // First tick fires immediately; skip it so we don't
        // busy-loop on a path that's been missing for a
        // microsecond.
        loop {
            interval.tick().await;
            if !repo_path.join(".beads").exists() {
                continue;
            }
            let still_ours = state
                .inner
                .lock()
                .ok()
                .and_then(|g| g.as_ref().map(|h| h.repo_path == repo_path))
                .unwrap_or(false);
            if !still_ours {
                return;
            }
            log::info!(
                ".beads appeared, re-attaching watcher for {}",
                repo_path.display()
            );
            if let Err(e) = state.attach(app.clone(), repo_path.clone()) {
                log::error!(
                    "Failed to re-attach watcher for {}: {e}",
                    repo_path.display()
                );
            }
            return;
        }
    });
}

/// Tauri command: replace the live beads watcher with one rooted
/// at `repo_path`. Called from the React side whenever the active
/// repo changes so `beads-issue-*` events carry the right
/// `repo_path` payload (the frontend filters on
/// `event.payload.repo_path === activeRepoPath`).
#[tauri::command]
pub async fn attach_watch_repo(
    app: AppHandle,
    state: tauri::State<'_, WatcherState>,
    repo_path: String,
) -> Result<(), String> {
    state.attach(app, PathBuf::from(repo_path))
}

/// Last seen content of each embedded Dolt manifest under a watched
/// `.beads/`, keyed by the path `notify` reports.
type ManifestCache = HashMap<PathBuf, Vec<u8>>;

/// What file events say about a workspace, weakest first, so a batch
/// reports its strongest event.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum ChangeSignal {
    /// Nothing bd-related changed.
    None,
    /// A bd command may have changed the issues: re-read them.
    Touched,
    /// The embedded Dolt store committed a write: re-read, and report
    /// it even if the issue list didn't change (`beads-store-changed`).
    StoreWrite,
}

/// What a debounced batch says about the workspace.
fn batch_signal(batch: &DebouncedEventBatch, manifests: &mut ManifestCache) -> ChangeSignal {
    match batch {
        DebouncedEventBatch::Events(events) => events_signal(events, manifests),
        // The backend dropped events (e.g. inotify queue overflow), so
        // a bd write may be among them: re-read instead of guessing.
        // Not a store write: a rescan says nothing about the cause, and
        // reporting one could loop if refetches cause further rescans.
        DebouncedEventBatch::Rescan => {
            log::warn!("beads watcher: backend reported missed events, re-reading");
            ChangeSignal::Touched
        }
        // `DebouncedEventBatch` is non-exhaustive; treat anything new
        // like a rescan rather than silently dropping it.
        _ => ChangeSignal::Touched,
    }
}

/// The strongest bd change signal among `events`.
///
/// The watcher's data source is `bd list --all --json`, not
/// `.beads/issues.jsonl` (see `read_issues_via_bd` for why — bd
/// 1.0.x's Dolt backend rewrites the JSONL lazily, so a bare
/// `bd update` only touches `.beads/last-touched` +
/// `.beads/embeddeddolt/...`). Signals:
///
/// - `.beads/last-touched`, which most bd commands rewrite (reads
///   like `bd show` included, writes like `bd comments add` not);
/// - any `*.jsonl` in `.beads/` (JSONL-only workspaces, exports);
/// - a changed embedded Dolt manifest (`embeddeddolt/**/manifest`).
///   It names the database root, so its content changes on every
///   commit, i.e. on every bd write, and on nothing else: reads
///   (including the watcher's own `bd list` and every read the views
///   refetch) rewrite it with the same bytes. Comparing content, not
///   timestamps, is what keeps the watcher and the frontend's
///   `beads-store-changed` refetches from re-triggering it, which is
///   also why only this signal is a [`ChangeSignal::StoreWrite`]:
///   `last-touched` is rewritten by reads like `bd show`. Every
///   other embedded Dolt file stays ignored: Dolt touches a dozen of
///   them (journal, journal.idx, temptf/...) on reads and writes
///   alike, which once fired a `bd list` storm (CI run 28197764540,
///   cache update at 43321 ms instead of the 3000 ms budget).
///
/// Every manifest event updates `manifests`, so the batch is never
/// short-circuited. The watcher is already scoped to `.beads/`, so
/// the path prefix isn't re-checked: on platforms that resolve
/// symlinks (e.g. macOS `/tmp` → `/private/tmp`) `notify` reports
/// the resolved path, and a string comparison would miss every event.
fn events_signal(events: &[DebouncedEvent], manifests: &mut ManifestCache) -> ChangeSignal {
    events
        .iter()
        .map(|e| path_signal(&e.path, manifests))
        .fold(ChangeSignal::None, Ord::max)
}

fn path_signal(path: &Path, manifests: &mut ManifestCache) -> ChangeSignal {
    if !path.is_file() {
        return ChangeSignal::None;
    }
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return ChangeSignal::None;
    };
    if path.components().any(|c| c.as_os_str() == "embeddeddolt") {
        return if name == "manifest" {
            dolt_manifest_signal(path, manifests)
        } else {
            ChangeSignal::None
        };
    }
    if name == "last-touched" || name.ends_with(".jsonl") {
        ChangeSignal::Touched
    } else {
        ChangeSignal::None
    }
}

/// Compare the manifest at `path` with its last seen content. A
/// manifest seen for the first time (after attach) is only
/// [`ChangeSignal::Touched`]: the re-read still catches a write to
/// the issue list, and the watcher's own baseline read rewrites the
/// manifest right after attach, which must not count as a write.
fn dolt_manifest_signal(path: &Path, manifests: &mut ManifestCache) -> ChangeSignal {
    // A failed read is a manifest being replaced; its replacement
    // fires its own event.
    let Ok(content) = std::fs::read(path) else {
        return ChangeSignal::None;
    };
    match manifests.insert(path.to_path_buf(), content) {
        None => ChangeSignal::Touched,
        Some(seen) if Some(&seen) == manifests.get(path) => ChangeSignal::None,
        Some(_) => ChangeSignal::StoreWrite,
    }
}

/// Build a debouncer that never observes any path. Used as the
/// payload of a "directory missing" `WatcherHandle` so `Drop`
/// remains well-defined without the test code having to construct
/// one.
fn build_noop_debouncer() -> Debouncer<RecommendedWatcher> {
    new_debouncer(
        Duration::from_millis(250),
        |_result: DebounceEventResult| {},
    )
    .expect("build noop debouncer")
}

/// Ensure the diff and snapshot machinery is reachable from the
/// existing tests in `tests/` (which use the
/// `beads_export_for_tests` re-export). Currently a no-op marker
/// — kept here so future test refactors can import this module's
/// helpers without depending on private items.
#[allow(dead_code)]
fn _ensure_module_linked(_p: &Path) {}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::beads::{Issue, IssueStatus, ISSUE_STATUS_CLOSED, ISSUE_STATUS_OPEN};
    use std::fs;
    use std::sync::mpsc;
    use std::time::Instant;
    use tempfile::TempDir;

    fn workspace_with(metadata: Option<&str>, config: Option<&str>) -> TempDir {
        let tmp = TempDir::new().expect("tempdir");
        let beads = tmp.path().join(".beads");
        fs::create_dir_all(&beads).expect("mkdir");
        if let Some(m) = metadata {
            fs::write(beads.join("metadata.json"), m).expect("write metadata");
        }
        if let Some(c) = config {
            fs::write(beads.join("config.yaml"), c).expect("write config");
        }
        tmp
    }

    fn handle_for(repo_path: &str, live: bool) -> WatcherHandle {
        WatcherHandle {
            _debouncer: build_noop_debouncer(),
            snapshot: WatcherSnapshot::new(),
            repo_path: PathBuf::from(repo_path),
            stopped: Arc::new(AtomicBool::new(false)),
            live,
        }
    }

    #[test]
    fn rescan_batch_triggers_refresh() {
        let mut manifests = ManifestCache::new();
        assert_eq!(
            batch_signal(&DebouncedEventBatch::Rescan, &mut manifests),
            ChangeSignal::Touched
        );
        assert_eq!(
            batch_signal(&DebouncedEventBatch::Events(Vec::new()), &mut manifests),
            ChangeSignal::None
        );
    }

    /// `bd comments add` and gate writes are invisible to `last-touched`
    /// or to `bd list --all`; only the embedded Dolt manifest records
    /// them (Collier-0zf, Collier-7yt).
    #[test]
    fn dolt_manifest_signals_content_changes_only() {
        use notify_debouncer_mini::DebouncedEventKind;
        let tmp = TempDir::new().expect("tempdir");
        let beads = tmp.path().join(".beads");
        let noms = beads.join("embeddeddolt/db/.dolt/noms");
        fs::create_dir_all(&noms).expect("mkdir noms");
        let manifest = noms.join("manifest");
        let journal = noms.join("vvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvv");
        fs::write(&journal, "chunks").expect("write journal");
        let mut manifests = ManifestCache::new();
        let mut fires = |paths: &[&Path]| {
            let events: Vec<DebouncedEvent> = paths
                .iter()
                .map(|p| DebouncedEvent::new(p.to_path_buf(), DebouncedEventKind::Any))
                .collect();
            events_signal(&events, &mut manifests)
        };
        use ChangeSignal::{None as Quiet, StoreWrite, Touched};

        fs::write(&manifest, "5:__DOLT__:root-a").expect("write manifest");
        assert_eq!(fires(&[&manifest]), Touched, "first sight of a manifest");
        // A read rewrites the manifest with the same root.
        fs::write(&manifest, "5:__DOLT__:root-a").expect("rewrite manifest");
        assert_eq!(fires(&[&manifest, &journal]), Quiet, "unchanged root");
        fs::write(&manifest, "5:__DOLT__:root-b").expect("commit");
        assert_eq!(fires(&[&manifest]), StoreWrite, "new root");
        assert_eq!(fires(&[&manifest]), Quiet, "root already seen");

        // The batch reports its strongest event, and every manifest in
        // it is recorded, so the next unchanged rewrite stays quiet.
        let touched = beads.join("last-touched");
        fs::write(&touched, "id").expect("write last-touched");
        fs::write(&manifest, "5:__DOLT__:root-c").expect("commit");
        assert_eq!(fires(&[&touched, &manifest]), StoreWrite);
        assert_eq!(fires(&[&manifest]), Quiet, "root-c recorded");
        assert_eq!(fires(&[&manifest, &touched]), Touched);

        let jsonl = beads.join("issues.jsonl");
        let swap = beads.join("issues.jsonl.swp");
        fs::write(&jsonl, "").expect("write jsonl");
        fs::write(&swap, "").expect("write swap");
        assert_eq!(fires(&[&jsonl]), Touched);
        assert_eq!(fires(&[&swap, &journal]), Quiet);
        assert_eq!(fires(&[&beads.join("gone.jsonl")]), Quiet, "vanished file");
    }

    /// A seeded refresher whose reads all return `issues`.
    fn fixed_refresher(issues: Vec<Issue>) -> (Refresher<Recorder>, Recorder) {
        let read: ReadFn = Box::new(move |_| {
            let issues = issues.clone();
            Box::pin(async move { Some(issues) })
        });
        let (refresher, sink) = recording_refresher_with(Path::new("/repo"), read);
        refresher.inner.fold(Vec::new());
        sink.take();
        (refresher, sink)
    }

    fn settle(refresher: &Refresher<Recorder>) {
        assert!(wait_until(Duration::from_secs(5), || !refresher
            .inner
            .lock_queue()
            .running));
    }

    /// A gate is hidden from `bd list --all`, so its write diffs empty;
    /// the frontend must still learn about it (Collier-7yt).
    #[test]
    fn store_write_without_list_change_reports_store_changed() {
        let (refresher, sink) = fixed_refresher(Vec::new());

        refresher.request(ChangeSignal::StoreWrite);
        settle(&refresher);
        let events = sink.take();
        assert_eq!(events.len(), 1, "{events:?}");
        assert_eq!(events[0].0, "beads-store-changed");
        assert_eq!(events[0].1["repo_path"], "/repo");

        // A bd read (e.g. `bd show` rewriting last-touched) stays quiet,
        // so view refetches can't feed back into the watcher.
        refresher.request(ChangeSignal::Touched);
        settle(&refresher);
        assert!(sink.take().is_empty(), "a touch without a write is silent");
    }

    #[test]
    fn store_write_with_list_change_sends_only_the_diff() {
        let issue = make_issue("beads-1", "New", ISSUE_STATUS_OPEN.to_string());
        let (refresher, sink) = fixed_refresher(vec![issue]);

        refresher.request(ChangeSignal::StoreWrite);
        settle(&refresher);
        let names: Vec<String> = sink.take().into_iter().map(|(e, _)| e).collect();
        assert_eq!(names, ["beads-issue-created"]);
    }

    #[test]
    fn failed_read_still_reports_a_store_write() {
        let read: ReadFn = Box::new(|_| Box::pin(async { None }));
        let (refresher, sink) = recording_refresher_with(Path::new("/repo"), read);

        refresher.request(ChangeSignal::StoreWrite);
        settle(&refresher);
        let names: Vec<String> = sink.take().into_iter().map(|(e, _)| e).collect();
        assert_eq!(names, ["beads-store-changed"]);
    }

    #[test]
    fn reattach_keeps_live_watcher_for_same_path_only() {
        let state = WatcherState::new();
        assert!(!state.has_live_watcher_for(Path::new("/repo")));

        // A placeholder (no `.beads/` yet) must stay replaceable.
        *state.inner.lock().unwrap() = Some(handle_for("/repo", false));
        assert!(!state.has_live_watcher_for(Path::new("/repo")));

        *state.inner.lock().unwrap() = Some(handle_for("/repo", true));
        assert!(state.has_live_watcher_for(Path::new("/repo")));
        assert!(!state.has_live_watcher_for(Path::new("/other")));
        // Verbatim comparison: events carry this exact string.
        assert!(!state.has_live_watcher_for(Path::new("/repo/.")));
    }

    #[test]
    fn remote_detection_embedded_is_local() {
        let ws = workspace_with(
            Some(r#"{"backend":"dolt","dolt_mode":"embedded"}"#),
            Some("dolt.mode: server\n"),
        );
        // An explicit metadata mode wins over config.yaml, as in bd.
        assert!(!is_remote_dolt_workspace(ws.path()));
    }

    #[test]
    fn remote_detection_server_modes() {
        for mode in ["server", "proxied-server", "SERVER"] {
            let meta = format!(r#"{{"backend":"dolt","dolt_mode":"{mode}"}}"#);
            let ws = workspace_with(Some(&meta), None);
            assert!(is_remote_dolt_workspace(ws.path()), "mode {mode}");
        }
    }

    #[test]
    fn remote_detection_remote_host_implies_server() {
        let ws = workspace_with(
            Some(r#"{"backend":"dolt","dolt_server_host":"dolt.example.com"}"#),
            None,
        );
        assert!(is_remote_dolt_workspace(ws.path()));
        let local = workspace_with(
            Some(r#"{"backend":"dolt","dolt_server_host":"127.0.0.1"}"#),
            None,
        );
        assert!(!is_remote_dolt_workspace(local.path()));
    }

    #[test]
    fn remote_detection_config_yaml_fallback() {
        let ws = workspace_with(
            Some(r#"{"backend":"dolt"}"#),
            Some("# comment\ndolt.mode: \"server\"  # shared\n"),
        );
        assert!(is_remote_dolt_workspace(ws.path()));
        let none = workspace_with(None, Some("export.auto: false\n"));
        assert!(!is_remote_dolt_workspace(none.path()));
    }

    fn make_issue(id: &str, title: &str, status: IssueStatus) -> Issue {
        // Thin wrapper over `Issue::test_default` so the
        // watcher-test call sites stay readable (`make_issue(...)`
        // is shorter at 20+ call sites than `Issue::test_default(...)`)
        // — see `beads::types::Issue::test_default` for the canonical
        // 18-field defaults.
        Issue::test_default(id, title, status)
    }

    /// Build a temp dir with a `.beads/issues.jsonl` file inside.
    fn make_beads_fixture() -> (TempDir, PathBuf) {
        let tmp = TempDir::new().expect("create tempdir");
        let beads = tmp.path().join(".beads");
        fs::create_dir_all(&beads).expect("create .beads dir");
        fs::write(beads.join("issues.jsonl"), "").expect("write seed jsonl");
        (tmp, beads)
    }

    /// Mirror of `spawn_watcher`'s event-filtering, but with a
    /// caller-provided callback instead of an `AppHandle::emit`.
    /// Kept private so the only public path is `spawn_watcher`.
    fn watch_dir_for_test<F>(dir: &Path, mut on_event: F) -> Debouncer<RecommendedWatcher>
    where
        F: FnMut() + Send + 'static,
    {
        let mut manifests = ManifestCache::new();
        let mut debouncer = new_debouncer(
            Duration::from_millis(250),
            move |result: DebounceEventResult| {
                if let Ok(events) = result {
                    if batch_signal(&events, &mut manifests) != ChangeSignal::None {
                        on_event();
                    }
                }
            },
        )
        .expect("create debouncer");
        debouncer
            .watcher()
            .watch(dir, RecursiveMode::Recursive)
            .expect("watch dir");
        debouncer
    }

    // ================================================================
    // diff_snapshot unit tests
    // ================================================================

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

    /// Records what the watcher would emit, in order.
    #[derive(Clone, Default)]
    struct Recorder(Arc<Mutex<Vec<(String, serde_json::Value)>>>);

    impl EventSink for Recorder {
        fn send<P: Serialize + Clone>(&self, event: &str, payload: P) {
            let value = serde_json::to_value(payload).expect("serialize payload");
            self.0.lock().unwrap().push((event.to_string(), value));
        }
    }

    impl Recorder {
        fn take(&self) -> Vec<(String, serde_json::Value)> {
            std::mem::take(&mut *self.0.lock().unwrap())
        }
    }

    fn recording_refresher(repo_path: &Path) -> (Refresher<Recorder>, Recorder) {
        recording_refresher_with(repo_path, read_via_bd())
    }

    fn recording_refresher_with(repo_path: &Path, read: ReadFn) -> (Refresher<Recorder>, Recorder) {
        let sink = Recorder::default();
        let refresher = Refresher::new(
            sink.clone(),
            repo_path.to_path_buf(),
            WatcherSnapshot::new(),
            Arc::new(AtomicBool::new(false)),
            read,
        );
        (refresher, sink)
    }

    /// Poll `cond` every 10 ms until it holds or `timeout` passes.
    fn wait_until(timeout: Duration, cond: impl Fn() -> bool) -> bool {
        let deadline = Instant::now() + timeout;
        while !cond() {
            if Instant::now() >= deadline {
                return false;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        true
    }

    #[test]
    fn requests_during_a_read_queue_exactly_one_more_read() {
        use std::sync::atomic::AtomicUsize;
        use tokio::sync::Semaphore;

        let open = vec![make_issue("beads-1", "Flip", ISSUE_STATUS_OPEN.to_string())];
        let closed = vec![make_issue(
            "beads-1",
            "Flip",
            ISSUE_STATUS_CLOSED.to_string(),
        )];
        // Read 1 started before the write (unchanged list) and blocks
        // until released; read 2 sees the write.
        let reads = Arc::new(AtomicUsize::new(0));
        let gate = Arc::new(Semaphore::new(0));
        let read: ReadFn = {
            let (reads, gate) = (Arc::clone(&reads), Arc::clone(&gate));
            let (open, closed) = (open.clone(), closed.clone());
            Box::new(move |_| {
                let n = reads.fetch_add(1, Ordering::SeqCst);
                let gate = Arc::clone(&gate);
                let result = if n == 0 { open.clone() } else { closed.clone() };
                Box::pin(async move {
                    if n == 0 {
                        let _permit = gate.acquire().await.expect("gate open");
                    }
                    Some(result)
                })
            })
        };
        let (refresher, sink) = recording_refresher_with(Path::new("/repo"), read);
        refresher.inner.fold(open);
        sink.take();

        refresher.request(ChangeSignal::Touched);
        assert!(wait_until(Duration::from_secs(5), || reads
            .load(Ordering::SeqCst)
            == 1));
        for _ in 0..3 {
            refresher.request(ChangeSignal::Touched);
        }
        std::thread::sleep(Duration::from_millis(50));
        assert_eq!(reads.load(Ordering::SeqCst), 1, "reads must not overlap");

        gate.add_permits(1);
        assert!(wait_until(Duration::from_secs(5), || !refresher
            .inner
            .lock_queue()
            .running));
        assert_eq!(
            reads.load(Ordering::SeqCst),
            2,
            "three requests, one queued read"
        );
        let events = sink.take();
        assert_eq!(events.len(), 1, "{events:?}");
        assert_eq!(events[0].0, "beads-issue-updated");
        assert_eq!(events[0].1["issue"]["status"], ISSUE_STATUS_CLOSED);
    }

    #[test]
    fn a_failed_read_is_flagged_until_a_read_succeeds() {
        use std::sync::atomic::AtomicUsize;

        let open = vec![make_issue("beads-1", "Keep", ISSUE_STATUS_OPEN.to_string())];
        // Read 1 fails (server unreachable), read 2 succeeds unchanged.
        let reads = Arc::new(AtomicUsize::new(0));
        let read: ReadFn = {
            let (reads, open) = (Arc::clone(&reads), open.clone());
            Box::new(move |_| {
                let n = reads.fetch_add(1, Ordering::SeqCst);
                let result = (n > 0).then(|| open.clone());
                Box::pin(async move { result })
            })
        };
        let (refresher, sink) = recording_refresher_with(Path::new("/repo"), read);
        refresher.inner.fold(open);
        sink.take();

        refresher.request(ChangeSignal::StoreWrite);
        assert!(wait_until(Duration::from_secs(5), || reads
            .load(Ordering::SeqCst)
            == 1
            && !refresher.inner.lock_queue().running));
        assert!(refresher.last_read_failed());
        sink.take();

        refresher.request(ChangeSignal::Touched);
        assert!(wait_until(Duration::from_secs(5), || reads
            .load(Ordering::SeqCst)
            == 2
            && !refresher.inner.lock_queue().running));
        assert!(!refresher.last_read_failed());
    }

    #[test]
    fn first_read_ships_the_whole_list_as_the_baseline() {
        // The baseline must never be newer than the React cache: the
        // read that establishes it goes to the frontend in full, so a
        // write it already contains cannot be lost (Collier-dc0).
        let (refresher, sink) = recording_refresher(Path::new("/repo"));
        let issues = vec![
            make_issue("beads-1", "First", ISSUE_STATUS_CLOSED.to_string()),
            make_issue("beads-2", "Second", ISSUE_STATUS_OPEN.to_string()),
        ];
        refresher.inner.fold(issues.clone());

        let events = sink.take();
        assert_eq!(events.len(), 1, "{events:?}");
        let (event, payload) = &events[0];
        assert_eq!(event, "beads-data-reset");
        assert_eq!(payload["repo_path"], "/repo");
        assert_eq!(payload["issues"][0]["id"], "beads-1");
        assert_eq!(payload["issues"][0]["status"], ISSUE_STATUS_CLOSED);
        assert_eq!(payload["issues"].as_array().map(Vec::len), Some(2));

        refresher.inner.fold(issues);
        assert!(sink.take().is_empty(), "an unchanged read must stay silent");
    }

    #[test]
    fn later_reads_ship_only_the_diff() {
        let (refresher, sink) = recording_refresher(Path::new("/repo"));
        refresher.inner.fold(vec![make_issue(
            "beads-1",
            "Flip",
            ISSUE_STATUS_OPEN.to_string(),
        )]);
        sink.take();

        refresher.inner.fold(vec![make_issue(
            "beads-1",
            "Flip",
            ISSUE_STATUS_CLOSED.to_string(),
        )]);
        let events = sink.take();
        assert_eq!(events.len(), 1, "{events:?}");
        assert_eq!(events[0].0, "beads-issue-updated");
        assert_eq!(events[0].1["issue"]["status"], ISSUE_STATUS_CLOSED);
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

    // ================================================================
    // Existing watcher integration tests (kept verbatim)
    // ================================================================

    #[test]
    fn test_watch_emits_within_500ms() {
        let (_tmp, beads_dir) = make_beads_fixture();
        let (tx, rx) = mpsc::channel();

        let _watcher = watch_dir_for_test(&beads_dir, move || {
            let _ = tx.send(());
        });

        // Give the platform-specific watcher a moment to register
        // the watch — fsnotify backends (especially macOS FSEvents)
        // can drop the very first event if it's written immediately
        // after `watch()` returns.
        std::thread::sleep(Duration::from_millis(100));

        let started = Instant::now();
        fs::write(beads_dir.join("issues.jsonl"), "id-1\n").expect("write change");

        let received = rx.recv_timeout(Duration::from_millis(500));
        let elapsed = started.elapsed();

        assert!(
            received.is_ok(),
            "expected a watcher callback within 500ms, got timeout after {elapsed:?}"
        );
        assert!(
            elapsed < Duration::from_millis(500),
            "event arrived in {elapsed:?}, expected < 500ms"
        );
        println!("emitted within {elapsed:?}");
    }

    #[test]
    fn test_watcher_drop() {
        let (_tmp, beads_dir) = make_beads_fixture();
        let (tx, _rx) = mpsc::channel();

        let handle = watch_dir_for_test(&beads_dir, move || {
            let _ = tx.send(());
        });

        // Drop the watcher explicitly. The debouncer's background
        // thread must shut down — if it leaked, the test runner
        // would either hang on teardown or report "thread X did
        // not exit".
        drop(handle);

        // Sanity: writing to the dir after drop must not crash
        // anything. (The dropped debouncer simply won't fire any
        // callbacks.)
        std::thread::sleep(Duration::from_millis(100));
        fs::write(beads_dir.join("issues.jsonl"), "post-drop\n").expect("write after drop");

        // Give the (dropped) watcher's old thread a moment to
        // confirm it really shut down. If it didn't, the next
        // assertion would still pass but a leaked-thread test
        // would catch it on cleanup.
        std::thread::sleep(Duration::from_millis(300));
    }

    // ================================================================
    // Dolt server mode against a real `dolt sql-server` (Collier-34s)
    // ================================================================

    /// A `dolt sql-server` on a free loopback port, killed on drop.
    struct DoltServer(std::process::Child);

    impl Drop for DoltServer {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    fn run_ok(cmd: &mut std::process::Command) -> String {
        let out = cmd
            .output()
            .unwrap_or_else(|e| panic!("spawn {cmd:?}: {e}"));
        assert!(
            out.status.success(),
            "{cmd:?} failed:\n{}\n{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    /// Block until `sink` has recorded an event matching `pred`.
    fn wait_for_event(
        sink: &Recorder,
        timeout: Duration,
        pred: impl Fn(&str, &serde_json::Value) -> bool,
    ) {
        let deadline = Instant::now() + timeout;
        while Instant::now() < deadline {
            if sink.0.lock().unwrap().iter().any(|(e, p)| pred(e, p)) {
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        panic!(
            "no matching event within {timeout:?}; got {:?}",
            sink.0.lock().unwrap()
        );
    }

    /// Two bd clients share one database on a real Dolt SQL server:
    /// `local` is the workspace Collier watches, `remote` stands in for
    /// another machine. A write through `remote` never touches
    /// `local/.beads/`, so only the server-mode poll can report it.
    /// Ignored by default (needs `dolt` + `bd`, ~20 s); see
    /// docs/developer/testing.md for how to run it.
    #[test]
    #[ignore = "needs dolt and bd on PATH; see docs/developer/testing.md"]
    fn server_mode_poll_reports_a_remote_write() {
        use std::process::{Command, Stdio};
        let Ok(dolt) = which::which("dolt") else {
            eprintln!("SKIP: dolt not on PATH");
            return;
        };
        if which::which("bd").is_err() {
            eprintln!("SKIP: bd not on PATH");
            return;
        }

        let tmp = TempDir::new().expect("tempdir");
        // Private dolt home: never touch the developer's ~/.dolt config.
        let dolt_home = tmp.path().join("dolt-home");
        let data_dir = tmp.path().join("server");
        fs::create_dir_all(&dolt_home).expect("mkdir dolt home");
        fs::create_dir_all(&data_dir).expect("mkdir data dir");
        let dolt_cmd = |args: &[&str]| {
            let mut cmd = Command::new(&dolt);
            cmd.args(args).env("DOLT_ROOT_PATH", &dolt_home);
            cmd
        };
        for (key, value) in [
            ("user.name", "collier-test"),
            ("user.email", "collier-test@example.invalid"),
            ("versioncheck.disabled", "true"),
        ] {
            run_ok(&mut dolt_cmd(&["config", "--global", "--add", key, value]));
        }
        let port = std::net::TcpListener::bind("127.0.0.1:0")
            .and_then(|l| l.local_addr())
            .expect("free port")
            .port()
            .to_string();
        let data_dir_arg = data_dir.to_string_lossy().to_string();
        let _server = DoltServer(
            dolt_cmd(&[
                "sql-server",
                "--host",
                "127.0.0.1",
                "--port",
                &port,
                "--data-dir",
                &data_dir_arg,
            ])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("start dolt sql-server"),
        );
        let addr = format!("127.0.0.1:{port}");
        let up_by = Instant::now() + Duration::from_secs(30);
        while std::net::TcpStream::connect(&addr).is_err() {
            assert!(
                Instant::now() < up_by,
                "dolt sql-server never listened on {addr}"
            );
            std::thread::sleep(Duration::from_millis(200));
        }

        let bd_in = |dir: &Path| {
            let mut cmd = Command::new("bd");
            cmd.current_dir(dir).env_remove("BD_SYNC_REMOTE");
            cmd
        };
        let init = |name: &str, extra: &[&str]| -> PathBuf {
            let dir = tmp.path().join(name);
            fs::create_dir_all(&dir).expect("mkdir workspace");
            run_ok(Command::new("git").args(["init", "-q"]).current_dir(&dir));
            run_ok(
                bd_in(&dir)
                    .args([
                        "init",
                        "--server",
                        "--external",
                        "--server-host",
                        "127.0.0.1",
                    ])
                    .args(["--server-port", &port, "-p", "polled"])
                    .args(["--non-interactive", "--quiet"])
                    .args(extra),
            );
            dir
        };
        let local = init("local", &[]);
        let remote = init("remote", &["--database", "polled"]);
        let id = run_ok(bd_in(&local).args(["create", "Polled issue", "--silent"]));
        assert!(
            is_remote_dolt_workspace(&local),
            "bd's own server-mode metadata must switch polling on"
        );

        let (refresher, sink) = recording_refresher(&local);
        refresher.request(ChangeSignal::Touched);
        spawn_remote_poll(refresher.clone());
        wait_for_event(&sink, Duration::from_secs(30), |event, p| {
            event == "beads-data-reset" && p["issues"][0]["status"] == ISSUE_STATUS_OPEN
        });
        sink.take();

        run_ok(bd_in(&remote).args(["update", "--quiet", "--status=in_progress", &id]));
        // One poll interval plus a generous allowance for the `bd list`.
        let interval = remote_poll::poll_interval(remote_poll::Activity::Background);
        wait_for_event(&sink, interval + Duration::from_secs(10), |event, p| {
            event == "beads-issue-updated"
                && p["issue"]["id"] == id.as_str()
                && p["issue"]["status"] == "in_progress"
        });
        let names: Vec<String> = sink.take().into_iter().map(|(e, _)| e).collect();
        assert_eq!(names, ["beads-issue-updated"]);

        // Polls that find nothing new stay silent.
        std::thread::sleep(interval + Duration::from_secs(1));
        assert!(sink.take().is_empty(), "an idle poll emitted events");

        // A comment from another client moves the comments hash. bd
        // 1.4 also counts it in the list; either way it must arrive.
        run_ok(bd_in(&remote).args(["comment", &id, "from another client"]));
        wait_for_event(&sink, interval + Duration::from_secs(10), |event, p| {
            event == "beads-store-changed"
                || (event == "beads-issue-updated" && p["issue"]["comment_count"] == 1)
        });
        refresher.inner.stopped.store(true, Ordering::SeqCst);
    }

    /// Writes in an embedded workspace that skip `last-touched`
    /// (`bd comments add`, Collier-0zf) or `bd list --all` (gates,
    /// Collier-7yt) still reach the frontend, and neither the
    /// watcher's own reads nor the views' refetches re-trigger it.
    /// Ignored by default (needs `bd`, ~25 s); see
    /// docs/developer/testing.md for how to run it.
    #[test]
    #[ignore = "needs bd on PATH; see docs/developer/testing.md"]
    fn embedded_writes_are_reported() {
        use std::process::Command;
        use std::sync::atomic::AtomicUsize;
        if which::which("bd").is_err() {
            eprintln!("SKIP: bd not on PATH");
            return;
        }

        let tmp = TempDir::new().expect("tempdir");
        let repo = tmp.path().to_path_buf();
        let bd = || {
            let mut cmd = Command::new("bd");
            cmd.current_dir(&repo).env_remove("BD_SYNC_REMOTE");
            cmd
        };
        run_ok(Command::new("git").args(["init", "-q"]).current_dir(&repo));
        run_ok(bd().args(["init", "-p", "embedded", "--non-interactive", "--quiet"]));
        let id = run_ok(bd().args(["create", "Commented issue", "--silent"]));

        let reads = Arc::new(AtomicUsize::new(0));
        let read: ReadFn = {
            let reads = Arc::clone(&reads);
            let read_bd = read_via_bd();
            Box::new(move |path| {
                reads.fetch_add(1, Ordering::SeqCst);
                read_bd(path)
            })
        };
        let (refresher, sink) = recording_refresher_with(&repo, read);
        let _debouncer =
            watch_beads_dir(&repo.join(".beads"), refresher.clone()).expect("watch .beads");
        refresher.request(ChangeSignal::Touched);
        wait_for_event(&sink, Duration::from_secs(30), |event, _| {
            event == "beads-data-reset"
        });
        // The baseline read rewrites the manifest it hasn't seen yet,
        // which costs one more (silent) read; let it pass.
        std::thread::sleep(Duration::from_secs(3));
        sink.take();

        run_ok(bd().args(["comments", "add", &id, "added outside Collier"]));
        wait_for_event(&sink, Duration::from_secs(15), |event, p| {
            event == "beads-issue-updated"
                && p["issue"]["id"] == id.as_str()
                && p["issue"]["comment_count"] == 1
        });

        // Reads rewrite the manifest without changing it: no read loop.
        let settled = reads.load(Ordering::SeqCst);
        std::thread::sleep(Duration::from_secs(3));
        assert!(
            reads.load(Ordering::SeqCst) <= settled + 1,
            "the watcher kept re-reading: {} reads after {settled}",
            reads.load(Ordering::SeqCst)
        );
        // bd commits a comment in more than one debounce window, so the
        // queued read may follow up with a (harmless) store change.
        let names: Vec<String> = sink.take().into_iter().map(|(e, _)| e).collect();
        assert_eq!(names[0], "beads-issue-updated", "{names:?}");
        assert!(
            names[1..].iter().all(|e| e == "beads-store-changed"),
            "{names:?}"
        );

        // A gate is hidden from `bd list --all`: the write diffs empty
        // and arrives as `beads-store-changed` (Collier-7yt).
        run_ok(bd().args(["create", "Live gate", "-t", "gate", "--silent"]));
        wait_for_event(&sink, Duration::from_secs(15), |event, _| {
            event == "beads-store-changed"
        });
        std::thread::sleep(Duration::from_secs(2));
        let names: Vec<String> = sink.take().into_iter().map(|(e, _)| e).collect();
        assert!(
            names.iter().all(|e| e == "beads-store-changed"),
            "{names:?}"
        );

        // The reads the views refetch on that event leave the store
        // alone, so they can't feed back into the watcher.
        for args in [
            vec!["gate", "list", "--all", "--json"],
            vec!["ready", "--json"],
            vec!["show", &id, "--json"],
            vec!["comments", &id, "--json"],
            vec!["history", &id, "--json"],
        ] {
            run_ok(bd().args(args));
        }
        std::thread::sleep(Duration::from_secs(2));
        assert!(sink.take().is_empty(), "view reads reported a change");
        refresher.inner.stopped.store(true, Ordering::SeqCst);
    }
}
