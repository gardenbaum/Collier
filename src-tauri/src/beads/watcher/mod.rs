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
//! Event surface (Native-01 B): one `beads-watcher-batch` event per
//! reconciliation, carrying a [`watch_batch::WatcherBatch`] with the
//! watcher's session and revision. A baseline (first read after
//! attach, oversized change, gap healing) carries the whole list; a
//! delta carries created/updated rows and deleted ids; a store batch
//! reports a write the list doesn't show (gates, comment edits). See
//! [`watch_batch`] for the contract.
//!
//! Parts (Collier-Native-01 F01), each with its own tests:
//! - [`signals`]: which file events mean a re-read or a store write;
//! - [`poll`]: server-mode table-hash probes;
//! - [`refresher`]: one read at a time, fold into the snapshot,
//!   publish the batch with session and revision;
//! - [`snapshot`]: baseline and diff, pure (no file system, no Tauri);
//! - this module: lifecycle (attach, retry, stop) and the Tauri
//!   commands. `tests/fixtures/watcher-replay.golden` pins the
//!   batches of a fixed change trail.
//!
//! Baseline invariant: the diff baseline is never newer than what the
//! React cache holds, otherwise a write that lands between the
//! frontend's own `bd list` and the baseline read diffs as "no
//! change" and is lost for good (the r10 E2E flake, Collier-dc0).
//! The baseline therefore only ever comes from a read whose result
//! is pushed to the frontend: the first read after attach ships the
//! whole list, every later read ships its diff. All reads of one
//! watcher run strictly one after another ([`Refresher`]), so they
//! fold into the baseline in the order they were taken.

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

use crate::beads::{remote_poll, stats, storage, watch_batch, BdError, Issue, IssueRow};

mod pending;
mod poll;
mod quick;
mod refresher;
mod signals;
mod snapshot;
mod targeted;

pub use pending::{Ended, PendingWrites, WriteEnd};
use poll::*;
use quick::*;
use refresher::*;
use signals::*;
pub use snapshot::{diff_snapshot, WatcherSnapshot};
use targeted::*;

/// Owns the background `notify` thread for the lifetime of the app.
///
/// Dropping the handle stops the watcher and joins its background
/// thread; Tauri's managed state guarantees this happens on app
/// exit.
pub struct WatcherHandle {
    _debouncer: Debouncer<RecommendedWatcher>,
    snapshot: WatcherSnapshot,
    /// Runs this watcher's reads; `None` for the placeholder.
    refresher: Option<Refresher<AppHandle>>,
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
        if let Some(refresher) = &self.refresher {
            refresher.stop();
        }
        crate::beads::serve::stop(&self.repo_path, &self.stopped);
        // The newest confirmed rows for the next start.
        if self.live {
            if let Some(snapshot) = self.snapshot.current() {
                crate::beads::start_cache::confirmed(
                    &self.repo_path.to_string_lossy(),
                    move || snapshot.owned_rows(),
                    true,
                );
            }
        }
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

    /// Replace the watcher for `repo_path` even when a live one covers
    /// it: after `bd connect`/`disconnect` the workspace reads from
    /// another backend, so the old baseline, poller and served reader
    /// are of no use (wave 2027 A1 review).
    pub fn restart(&self, app: AppHandle, repo_path: PathBuf) -> Result<(), String> {
        let old = self.inner.lock().expect("watcher mutex poisoned").take();
        if let Some(old) = old {
            old.stop();
        }
        crate::beads::serve::forget(&repo_path);
        self.attach(app, repo_path)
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

    /// The live watcher's refresher for `repo_path` (verbatim match).
    /// D06: the active watcher's last confirmed snapshot of
    /// `repo_path`, for evaluations (summary, attention, graph) that
    /// must not start bd. Shared, immutable: readers hold an `Arc`
    /// and compute outside every lock, so a slow reader never holds
    /// up the next diff; the old revision is freed when its last
    /// reader drops it. `None` when another workspace is watched
    /// (A → B never answers B with A's data), no read finished yet,
    /// the watcher stopped, or its last read failed (the snapshot may
    /// be stale; callers fall back to their own read).
    pub fn view(&self, repo_path: &str) -> Option<Arc<watch_batch::Snapshot>> {
        self.refresher_for(repo_path)?.view()
    }

    /// [`Self::view`], or, when there is none yet, the watcher's next
    /// read (Tempo-02 package 1). At start every view asks at once;
    /// without this each one that comes before the watcher's first
    /// read finished would start a full read of its own, and those
    /// reads queue behind each other on an embedded store (two to
    /// three full reads per start at 10,000 issues). `None` without a
    /// watcher for `repo_path` or when that read failed.
    pub async fn view_or_next_read(&self, repo_path: &str) -> Option<Arc<watch_batch::Snapshot>> {
        if let Some(view) = self.view(repo_path) {
            return Some(view);
        }
        self.current(repo_path).await
    }

    /// The active watcher's snapshot of `repo_path`, current as of
    /// this call (see [`Refresher::current_read`]): at once when no
    /// write or change signal came since its read, else after the
    /// watcher's next read. `None` without a watcher for `repo_path`
    /// or when that read failed; callers fall back to their own read.
    pub async fn current(&self, repo_path: &str) -> Option<Arc<watch_batch::Snapshot>> {
        self.refresher_for(repo_path)?
            .current_read(Duration::from_secs(15))
            .await
    }

    /// The active watcher's snapshot of `repo_path` if it is current
    /// right now, without waiting (see [`Refresher::current_now`]).
    pub fn current_now(&self, repo_path: &str) -> Option<Arc<watch_batch::Snapshot>> {
        self.refresher_for(repo_path)?.current_now()
    }

    /// A write to issue `id` of `repo_path` starts (C3). With
    /// `optimistic`, that row is shown until the write is confirmed.
    /// Hand the write's answer to [`WriteTicket::finish`]; a ticket
    /// dropped without it counts as a write whose outcome is unknown.
    /// Without a watcher for `repo_path` the ticket does nothing.
    pub fn write(&self, repo_path: &str, id: &str, optimistic: Option<IssueRow>) -> WriteTicket {
        let refresher = self.refresher_for(repo_path);
        // A row for another issue than the one written is not shown.
        let optimistic = optimistic.filter(|row| row.id == id);
        let began = optimistic.is_some() && refresher.is_some();
        if let (Some(refresher), Some(row)) = (&refresher, optimistic) {
            refresher.begin_write(row);
        }
        WriteTicket {
            refresher,
            id: id.to_string(),
            began,
        }
    }

    /// Issue `id` of `repo_path` was deleted by a command: it leaves
    /// the view at once; the next read confirms it.
    pub fn note_deleted(&self, repo_path: &str, id: &str) {
        if let Some(refresher) = self.refresher_for(repo_path) {
            refresher.note_deleted(id);
        }
    }

    fn refresher_for(&self, repo_path: &str) -> Option<Refresher<AppHandle>> {
        let guard = self.inner.lock().ok()?;
        let handle = guard.as_ref()?;
        if handle.repo_path.as_os_str() != std::ffi::OsStr::new(repo_path) {
            return None;
        }
        handle.refresher.clone()
    }
}

/// One write to one issue, from its start to bd's answer
/// ([`WatcherState::write`]).
pub struct WriteTicket {
    refresher: Option<Refresher<AppHandle>>,
    id: String,
    began: bool,
}

impl WriteTicket {
    /// The write ended with `result`: bd's answer is shown at once, a
    /// refusal gives the confirmed row back, an unclear outcome keeps
    /// what is shown until the next read settles it.
    pub fn finish(mut self, result: &Result<Issue, BdError>) {
        let end = match result {
            Ok(issue) if issue.id == self.id => WriteEnd::Accepted(Box::new(issue.row())),
            Ok(_) | Err(BdError::WriteUnclear { .. }) => WriteEnd::Unclear,
            Err(_) => WriteEnd::Refused,
        };
        if let Some(refresher) = self.refresher.take() {
            refresher.end_write(&self.id, self.began, end);
        }
    }
}

impl Drop for WriteTicket {
    fn drop(&mut self) {
        // The command was dropped before bd answered.
        if let Some(refresher) = self.refresher.take() {
            refresher.end_write(&self.id, self.began, WriteEnd::Unclear);
        }
    }
}

impl Default for WatcherState {
    fn default() -> Self {
        Self::new()
    }
}

/// Build a watcher on `<repo>/.beads/`: file signals (debounced
/// 250 ms, see [`signals`]) and, in server mode, the hash poll (see
/// [`poll`]) request re-reads; each read sends at most one
/// `beads-watcher-batch` event.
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
            refresher: None,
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
        Some(quick_via_bd()),
    );
    let debouncer = watch_beads_dir(&watch_dir, refresher.clone())?;

    log::info!("Watching beads directory: {}", watch_dir.display());

    // Establish the baseline now rather than on the first change, so
    // that change already takes the targeted path. The watch is live
    // before this read starts, so a write that lands meanwhile still
    // produces a change tick, which the refresher runs after this read.
    refresher.request(ChangeSignal::Touched);

    if is_http_workspace(&repo_path) {
        // No local database and no `bd sql`: ask the server for its
        // newest change instead of Dolt's table hashes (wave 2027 A1).
        spawn_http_poll(refresher.clone());
    } else if is_remote_dolt_workspace(&repo_path) {
        spawn_remote_poll(refresher.clone());
        // Tempo-01 package 3: full reads over `bd serve` from now on;
        // until it answers (or if it never does) the CLI reads.
        let served = repo_path.clone();
        let owner = stopped.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(e) = crate::beads::serve::start(&served, owner).await {
                log::info!("bd serve unavailable for {}: {e:?}", served.display());
            }
        });
    }

    Ok(WatcherHandle {
        _debouncer: debouncer,
        snapshot,
        refresher: Some(refresher),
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
    let mut manifests = prime_manifests(watch_dir);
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
/// repo changes so the batches carry the right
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

/// Tauri command: start the watcher for `repo_path` afresh after its
/// backend changed ([`WatcherState::restart`]).
#[tauri::command]
pub async fn restart_watch_repo(
    app: AppHandle,
    state: tauri::State<'_, WatcherState>,
    repo_path: String,
) -> Result<(), String> {
    state.restart(app, PathBuf::from(repo_path))
}

/// Tauri command: send the active watcher's current snapshot again as
/// a baseline, without a bd call. The frontend calls it when it sees
/// a gap in a session's revisions. Returns whether a baseline went
/// out (false: no matching watcher, or none read yet).
#[tauri::command]
pub fn watcher_resync(state: tauri::State<'_, WatcherState>, repo_path: String) -> bool {
    state.refresher_for(&repo_path).is_some_and(|r| r.resync())
}

/// Tauri command: ask the active watcher for one more read (window
/// focus). Coalesces with any read already queued; the result
/// arrives as a batch if anything changed. Returns false when no
/// watcher covers `repo_path`; the frontend then refetches itself.
#[tauri::command]
pub fn watcher_refresh(state: tauri::State<'_, WatcherState>, repo_path: String) -> bool {
    match state.refresher_for(&repo_path) {
        Some(r) => {
            r.refresh();
            true
        }
        None => false,
    }
}

/// Where a watcher stands, for [`watcher_position`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct WatcherPosition {
    pub session: u32,
    pub revision: u32,
}

/// Tauri command: the session and revision of the active watcher's
/// snapshot, without a bd call. The frontend compares it with the
/// last batch it applied (window focus) and asks for a resync when
/// they differ: a lost last batch has no successor to reveal the gap.
/// `None` without a watcher for `repo_path` or before its first read.
#[tauri::command]
pub fn watcher_position(
    state: tauri::State<'_, WatcherState>,
    repo_path: String,
) -> Option<WatcherPosition> {
    let snapshot = state.refresher_for(&repo_path)?.view()?;
    Some(WatcherPosition {
        session: snapshot.session,
        revision: snapshot.revision,
    })
}

/// Last seen content of each embedded Dolt manifest under a watched
/// `.beads/`, keyed by the path `notify` reports.
type ManifestCache = HashMap<PathBuf, Vec<u8>>;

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
            refresher: None,
        }
    }

    /// Tempo-02 package 1: the watcher's own first read rewrites the
    /// manifest with the same bytes; a primed cache keeps that quiet,
    /// a real commit after priming is still a store write.
    #[test]
    fn primed_manifests_keep_the_first_read_quiet() {
        use notify_debouncer_mini::DebouncedEventKind;
        let tmp = TempDir::new().expect("tempdir");
        let beads = tmp.path().join(".beads");
        let noms = beads.join("embeddeddolt/db/.dolt/noms");
        fs::create_dir_all(&noms).expect("mkdir noms");
        let manifest = noms.join("manifest");
        fs::write(&manifest, "5:__DOLT__:root-a").expect("write manifest");
        let mut manifests = prime_manifests(&beads);
        assert_eq!(manifests.len(), 1);
        let event = |p: &Path| {
            vec![DebouncedEvent::new(
                p.to_path_buf(),
                DebouncedEventKind::Any,
            )]
        };
        fs::write(&manifest, "5:__DOLT__:root-a").expect("rewrite manifest");
        assert_eq!(
            events_signal(&event(&manifest), &mut manifests),
            ChangeSignal::None,
            "the first read rewrote the same root"
        );
        fs::write(&manifest, "5:__DOLT__:root-b").expect("commit");
        assert_eq!(
            events_signal(&event(&manifest), &mut manifests),
            ChangeSignal::StoreWrite
        );
        assert!(prime_manifests(&tmp.path().join("missing")).is_empty());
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
        // With embedded Dolt, `last-touched` alone is a read (`bd show`
        // writes the id it showed): quiet, so the snapshot stays current.
        assert_eq!(fires(&[&manifest, &touched]), Quiet);
        assert_eq!(fires(&[&touched]), Quiet, "bd show in embedded mode");

        // Without embedded Dolt (server mode) it still means a re-read.
        let server = tmp.path().join("server/.beads");
        fs::create_dir_all(&server).expect("mkdir server");
        let server_touched = server.join("last-touched");
        fs::write(&server_touched, "id").expect("write last-touched");
        assert_eq!(fires(&[&server_touched]), Touched, "server mode");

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
        refresher.inner.fold(Vec::new(), false);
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
        assert_eq!(events[0].0, WATCHER_BATCH_EVENT);
        assert_eq!(events[0].1["repoPath"], "/repo");
        assert_eq!(events[0].1["kind"], "store");
        assert_eq!(events[0].1["categories"]["store"], true);
        assert_eq!(events[0].1["categories"]["rows"], false);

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
        let events = sink.take();
        assert_eq!(events.len(), 1, "{events:?}");
        assert_eq!(events[0].1["kind"], "delta");
        assert_eq!(events[0].1["created"][0], "beads-1");
        assert_eq!(events[0].1["upserts"][0]["id"], "beads-1");
        assert_eq!(
            events[0].1["categories"]["store"], false,
            "explained by the row"
        );
    }

    /// A failed read sends nothing (no "everything was deleted"), keeps
    /// the store write for the retry, and the next good read reports it.
    #[test]
    fn failed_read_keeps_the_store_write_for_the_retry() {
        use std::sync::atomic::AtomicUsize;
        let reads = Arc::new(AtomicUsize::new(0));
        let read: ReadFn = {
            let reads = Arc::clone(&reads);
            Box::new(move |_| {
                let n = reads.fetch_add(1, Ordering::SeqCst);
                Box::pin(async move { (n != 0).then(Vec::new) })
            })
        };
        let (refresher, sink) = recording_refresher_with(Path::new("/repo"), read);
        refresher.inner.fold(Vec::new(), false);
        sink.take();

        refresher.request(ChangeSignal::StoreWrite);
        assert!(wait_until(Duration::from_secs(5), || reads
            .load(Ordering::SeqCst)
            == 1
            && !refresher.inner.lock_queue().running));
        assert!(sink.take().is_empty(), "a failed read sends nothing");
        assert!(
            refresher.inner.lock_queue().store_write,
            "kept for the retry"
        );

        refresher.request(ChangeSignal::Touched);
        assert!(wait_until(Duration::from_secs(5), || reads
            .load(Ordering::SeqCst)
            == 2
            && !refresher.inner.lock_queue().running));
        let events = sink.take();
        assert_eq!(events.len(), 1, "{events:?}");
        assert_eq!(events[0].1["kind"], "store");
    }

    #[test]
    fn revisions_count_up_and_resync_resends_the_baseline() {
        let (refresher, sink) = recording_refresher(Path::new("/repo"));
        refresher.inner.fold(
            vec![make_issue("beads-1", "A", ISSUE_STATUS_OPEN.to_string())],
            false,
        );
        refresher.inner.fold(
            vec![make_issue("beads-1", "B", ISSUE_STATUS_OPEN.to_string())],
            false,
        );
        let events = sink.take();
        assert_eq!(events.len(), 2);
        let r0 = events[0].1["revision"].as_u64().unwrap();
        let r1 = events[1].1["revision"].as_u64().unwrap();
        assert_eq!(r1, r0 + 1);
        assert_eq!(events[0].1["session"], events[1].1["session"]);
        assert_eq!(events[1].1["activity"][0]["issueId"], "beads-1");

        assert!(refresher.resync());
        let events = sink.take();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].1["kind"], "baseline");
        assert_eq!(events[0].1["revision"].as_u64().unwrap(), r1);
        assert_eq!(events[0].1["upserts"][0]["title"], "B");
    }

    /// D06: a reader that took revision N keeps it while revision
    /// N+1 lands (no lock is held while it computes), unchanged rows
    /// are shared, not copied, and N is freed once its reader is done.
    #[test]
    fn a_view_stays_consistent_and_is_freed_after_its_last_reader() {
        let (refresher, _sink) = recording_refresher(Path::new("/repo"));
        assert!(refresher.view().is_none(), "no read yet");
        refresher.inner.fold(
            vec![
                make_issue("beads-1", "A", ISSUE_STATUS_OPEN.to_string()),
                make_issue("beads-2", "same", ISSUE_STATUS_OPEN.to_string()),
            ],
            false,
        );
        let reader = refresher.view().expect("seeded");
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
        let held = Arc::downgrade(&reader);
        let slow = {
            let barrier = barrier.clone();
            std::thread::spawn(move || {
                barrier.wait(); // the next revision lands meanwhile
                barrier.wait();
                let titles: Vec<_> = reader.rows().iter().map(|i| i.title.clone()).collect();
                (reader.revision, titles, reader)
            })
        };
        barrier.wait();
        refresher.inner.fold(
            vec![
                make_issue("beads-1", "B", ISSUE_STATUS_OPEN.to_string()),
                make_issue("beads-2", "same", ISSUE_STATUS_OPEN.to_string()),
            ],
            false,
        );
        barrier.wait();
        let (revision, titles, old) = slow.join().unwrap();
        let new = refresher.view().unwrap();
        assert_eq!(titles, vec!["A", "same"]);
        assert_eq!(new.revision, revision + 1);
        assert!(Arc::ptr_eq(
            old.get("beads-2").unwrap(),
            new.get("beads-2").unwrap()
        ));
        drop(old);
        assert!(held.upgrade().is_none(), "old revision freed");
    }

    /// D06: a failed or stopped watcher offers no view.
    #[test]
    fn failed_or_stopped_watchers_offer_no_view() {
        let (refresher, _sink) = recording_refresher(Path::new("/repo"));
        refresher.inner.fold(Vec::new(), false);
        assert!(refresher.view().is_some());
        refresher
            .inner
            .last_read_failed
            .store(true, Ordering::SeqCst);
        assert!(refresher.view().is_none());
        refresher
            .inner
            .last_read_failed
            .store(false, Ordering::SeqCst);
        refresher.stop();
        assert!(refresher.view().is_none());
    }

    /// C05: 100 quick A → B → A switches with slow reads. After the
    /// dust settles only the last watcher reads, stopped ones sent
    /// nothing after their stop, and no shared read is left behind.
    #[test]
    fn rapid_workspace_switches_leave_only_the_active_watcher() {
        use std::sync::atomic::AtomicUsize;
        let dirs = [TempDir::new().unwrap(), TempDir::new().unwrap()];
        let live_reads = Arc::new(AtomicUsize::new(0));
        let slow_read = |live: Arc<AtomicUsize>| -> ReadFn {
            Box::new(move |path: PathBuf| {
                let live = Arc::clone(&live);
                Box::pin(async move {
                    let argv = ["list", "--all", "--limit", "0", "--json"];
                    let out = crate::beads::read_share::shared_read(
                        &path,
                        &argv,
                        crate::beads::read_share::Priority::Background,
                        move || async move {
                            live.fetch_add(1, Ordering::SeqCst);
                            let _done = Decrement(live);
                            tokio::time::sleep(Duration::from_millis(300)).await;
                            Ok(crate::beads::runner::BdOutput::Text {
                                value: String::new(),
                            })
                        },
                    )
                    .await;
                    out.ok().map(|_| Vec::new())
                })
            })
        };
        let mut stopped = Vec::new();
        let mut active = None;
        for i in 0..100 {
            let dir = dirs[i % 2].path();
            if let Some((r, sink)) = active.take() {
                let r: Refresher<Recorder> = r;
                r.stop();
                stopped.push((r, sink));
            }
            let (r, sink) = recording_refresher_with(dir, slow_read(Arc::clone(&live_reads)));
            r.request(ChangeSignal::Touched);
            active = Some((r, sink));
        }
        for (_, sink) in &stopped {
            sink.take();
        }
        let (active, active_sink) = active.unwrap();
        assert!(wait_until(Duration::from_secs(5), || !active
            .inner
            .lock_queue()
            .running));
        assert!(wait_until(Duration::from_secs(5), || live_reads
            .load(Ordering::SeqCst)
            == 0));
        for (r, sink) in &stopped {
            assert!(
                !r.inner.lock_queue().running,
                "a stopped watcher still reads"
            );
            assert!(sink.take().is_empty(), "a stopped watcher sent an event");
        }
        assert_eq!(active_sink.take().len(), 1, "the active watcher's baseline");
    }

    /// Decrements a counter when dropped (also on cancellation).
    struct Decrement(Arc<std::sync::atomic::AtomicUsize>);
    impl Drop for Decrement {
        fn drop(&mut self) {
            self.0.fetch_sub(1, Ordering::SeqCst);
        }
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

    /// One line per recorded batch, without the session value (it is
    /// random) and without timings: what F01's refactor must keep.
    fn replay_line(event: &str, p: &serde_json::Value) -> String {
        let ids = |key: &str| -> String {
            let mut v: Vec<String> = p[key]
                .as_array()
                .into_iter()
                .flatten()
                .map(|x| x.get("id").unwrap_or(x).as_str().unwrap_or("?").to_string())
                .collect();
            v.sort();
            v.join(",")
        };
        let activity: Vec<String> = p["activity"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|a| {
                format!(
                    "{}:{}",
                    a["issueId"].as_str().unwrap_or("?"),
                    a["kind"].as_str().unwrap_or("?")
                )
            })
            .collect();
        format!(
            "{event} {} r{} up=[{}] created=[{}] deleted=[{}] activity=[{}] categories={} facets={}",
            p["kind"].as_str().unwrap_or("?"),
            p["revision"],
            ids("upserts"),
            ids("created"),
            ids("deleted"),
            activity.join(","),
            p["categories"],
            !p["facets"].is_null(),
        )
    }

    /// F01: a fixed change trail through the request queue. The
    /// recorded batches (kind, revision, ids, activity, categories,
    /// facets) must stay exactly as in `tests/fixtures/watcher-replay.golden`
    /// across refactors. Regenerate only on purpose with
    /// `WATCHER_REPLAY_WRITE=1`.
    #[test]
    fn replay_of_a_fixed_change_trail_matches_the_golden_record() {
        use std::collections::VecDeque;
        let a = make_issue("r-a", "Alpha", ISSUE_STATUS_OPEN.to_string());
        let b = make_issue("r-b", "Beta", ISSUE_STATUS_OPEN.to_string());
        let mut a2 = a.clone();
        a2.title = "Alpha 2".into();
        let mut b_closed = b.clone();
        b_closed.status = ISSUE_STATUS_CLOSED.to_string();
        let mut c = make_issue("r-c", "Gamma", ISSUE_STATUS_OPEN.to_string());
        c.labels = vec![crate::beads::Label {
            name: "ui".into(),
            color: None,
        }];
        c.assignee = Some("ada".into());
        let steps: Vec<(ChangeSignal, Vec<Issue>)> = vec![
            (ChangeSignal::Touched, vec![a.clone()]),
            (ChangeSignal::Touched, vec![a.clone(), b.clone()]),
            (ChangeSignal::Touched, vec![a2.clone(), b.clone()]),
            (ChangeSignal::Touched, vec![a2.clone(), b.clone()]),
            (ChangeSignal::StoreWrite, vec![a2.clone(), b.clone()]),
            (
                ChangeSignal::Touched,
                vec![a2.clone(), b_closed.clone(), c.clone()],
            ),
            (ChangeSignal::StoreWrite, vec![b_closed.clone(), c.clone()]),
            (ChangeSignal::Touched, vec![]),
        ];
        let script: Arc<Mutex<VecDeque<Vec<Issue>>>> =
            Arc::new(Mutex::new(steps.iter().map(|(_, l)| l.clone()).collect()));
        let read: ReadFn = {
            let script = Arc::clone(&script);
            Box::new(move |_| {
                let next = script.lock().unwrap().pop_front();
                Box::pin(async move { next })
            })
        };
        let (refresher, sink) = recording_refresher_with(Path::new("/repo"), read);
        let mut lines = Vec::new();
        let mut session = None;
        let mut record = |events: Vec<(String, serde_json::Value)>, lines: &mut Vec<String>| {
            for (event, payload) in events {
                let s = payload["session"].as_u64();
                assert!(session.is_none() || session == s, "one session per watcher");
                session = s;
                lines.push(replay_line(&event, &payload));
            }
        };
        for (i, (signal, _)) in steps.iter().enumerate() {
            lines.push(format!("# step {i}: {signal:?}"));
            refresher.request(*signal);
            settle(&refresher);
            record(sink.take(), &mut lines);
        }
        lines.push("# resync".into());
        assert!(refresher.resync());
        record(sink.take(), &mut lines);
        let got = lines.join("\n") + "\n";

        let golden = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/watcher-replay.golden"
        );
        if std::env::var_os("WATCHER_REPLAY_WRITE").is_some() {
            std::fs::write(golden, &got).expect("write golden");
        }
        let want = std::fs::read_to_string(golden).expect("golden record exists");
        assert_eq!(got, want, "watcher replay drifted from {golden}");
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
            None,
        );
        (refresher, sink)
    }

    /// The `kind` of every recorded watcher batch, in order.
    fn batch_kinds(events: Vec<(String, serde_json::Value)>) -> Vec<String> {
        events
            .into_iter()
            .map(|(e, p)| {
                assert_eq!(e, WATCHER_BATCH_EVENT);
                p["kind"].as_str().unwrap_or_default().to_string()
            })
            .collect()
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

    /// Tempo-02 package 1: a refresh (window focus at start) while a
    /// fresh read runs queues nothing; a change signal still does.
    #[test]
    fn a_refresh_during_a_fresh_read_queues_no_second_read() {
        use std::sync::atomic::AtomicUsize;
        use tokio::sync::Semaphore;

        let issues = vec![make_issue("beads-1", "One", ISSUE_STATUS_OPEN.to_string())];
        let reads = Arc::new(AtomicUsize::new(0));
        let gate = Arc::new(Semaphore::new(0));
        let read: ReadFn = {
            let (reads, gate) = (Arc::clone(&reads), Arc::clone(&gate));
            let issues = issues.clone();
            Box::new(move |_| {
                let n = reads.fetch_add(1, Ordering::SeqCst);
                let gate = Arc::clone(&gate);
                let result = issues.clone();
                Box::pin(async move {
                    if n == 0 {
                        let _permit = gate.acquire().await.expect("gate open");
                    }
                    Some(result)
                })
            })
        };
        let (refresher, _sink) = recording_refresher_with(Path::new("/repo-refresh"), read);
        refresher.request(ChangeSignal::Touched);
        assert!(wait_until(Duration::from_secs(5), || reads
            .load(Ordering::SeqCst)
            == 1));
        refresher.refresh();
        refresher.refresh();
        assert!(
            !refresher.inner.lock_queue().pending,
            "covered by the running read"
        );
        gate.add_permits(1);
        assert!(wait_until(Duration::from_secs(5), || !refresher
            .inner
            .lock_queue()
            .running));
        std::thread::sleep(Duration::from_millis(50));
        assert_eq!(reads.load(Ordering::SeqCst), 1, "no second read");

        // Without a read in flight a refresh reads.
        refresher.refresh();
        assert!(wait_until(Duration::from_secs(5), || reads
            .load(Ordering::SeqCst)
            == 2));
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
        refresher.inner.fold(open, false);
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
        assert_eq!(events[0].0, WATCHER_BATCH_EVENT);
        assert_eq!(events[0].1["upserts"][0]["status"], ISSUE_STATUS_CLOSED);
    }

    /// A reader that counts its reads; read `n` waits for a permit
    /// when `gated(n)`, and fails when `fails(n)`.
    fn counting_read(
        issues: Vec<Issue>,
        gated: fn(usize) -> bool,
        fails: fn(usize) -> bool,
    ) -> (
        ReadFn,
        Arc<std::sync::atomic::AtomicUsize>,
        Arc<tokio::sync::Semaphore>,
    ) {
        let reads = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let gate = Arc::new(tokio::sync::Semaphore::new(0));
        let read: ReadFn = {
            let (reads, gate) = (Arc::clone(&reads), Arc::clone(&gate));
            Box::new(move |_| {
                let n = reads.fetch_add(1, Ordering::SeqCst);
                let gate = Arc::clone(&gate);
                let issues = issues.clone();
                Box::pin(async move {
                    if gated(n) {
                        let _permit = gate.acquire().await.expect("gate open");
                    }
                    (!fails(n)).then_some(issues)
                })
            })
        };
        (read, reads, gate)
    }

    /// A reader over a list the test can change, and a helper that
    /// runs one read to its end.
    fn changing_read(issues: Vec<Issue>) -> (ReadFn, Arc<Mutex<Vec<Issue>>>) {
        let store = Arc::new(Mutex::new(issues));
        let read: ReadFn = {
            let store = Arc::clone(&store);
            Box::new(move |_| {
                let issues = store.lock().expect("store").clone();
                Box::pin(async move { Some(issues) })
            })
        };
        (read, store)
    }

    fn read_once(refresher: &Refresher<Recorder>) {
        refresher.request(ChangeSignal::Touched);
        settle(refresher);
    }

    fn titles(event: &serde_json::Value) -> Vec<String> {
        event["upserts"]
            .as_array()
            .expect("upserts")
            .iter()
            .map(|row| row["title"].as_str().expect("title").to_string())
            .collect()
    }

    /// C3: the row of a write in flight goes out at once, covers
    /// whatever a read brings meanwhile, and gives way to bd's answer.
    #[test]
    fn a_write_in_flight_is_never_undone_by_a_read() {
        let path = Path::new("/repo-pending-accepted");
        let open = make_issue("a", "Old", ISSUE_STATUS_OPEN.to_string());
        let (read, store) = changing_read(vec![open.clone()]);
        let (refresher, sink) = recording_refresher_with(path, read);
        read_once(&refresher);
        let baseline = sink.take();
        let r0 = baseline[0].1["revision"].as_u64().unwrap();

        let mut typed = open.row();
        typed.title = "Typed".to_string();
        refresher.begin_write(typed);
        let events = sink.take();
        assert_eq!(events.len(), 1, "{events:?}");
        assert_eq!(events[0].1["kind"], "delta");
        assert_eq!(events[0].1["revision"].as_u64().unwrap(), r0 + 1);
        assert_eq!(titles(&events[0].1), ["Typed"]);
        assert_eq!(events[0].1["pending"], serde_json::json!(["a"]));

        // Someone else assigns the issue while the write runs: the
        // read still carries the old title.
        store.lock().unwrap()[0].assignee = Some("bob".to_string());
        read_once(&refresher);
        let events = sink.take();
        assert_eq!(events.len(), 1, "{events:?}");
        assert_eq!(titles(&events[0].1), ["Typed"], "the typed row stays");
        assert_eq!(events[0].1["pending"], serde_json::json!(["a"]));
        // A resync must not undo it either.
        assert!(refresher.resync());
        assert_eq!(titles(&sink.take()[0].1), ["Typed"]);

        // bd accepts the write.
        crate::beads::read_share::bump_generation(path);
        let saved = {
            let mut store = store.lock().unwrap();
            store[0].title = "Typed".to_string();
            store[0].row()
        };
        refresher.end_write("a", true, WriteEnd::Accepted(Box::new(saved)));
        settle(&refresher);
        let events = sink.take();
        assert_eq!(titles(&events[0].1), ["Typed"]);
        assert_eq!(events[0].1["upserts"][0]["assignee"], "bob", "bd's answer");
        for (_, event) in &events {
            assert_eq!(event["pending"], serde_json::json!([]), "{event}");
        }
        assert!(
            refresher.inner.lock_view().is_empty(),
            "confirmed by the read"
        );
    }

    /// A watcher over one issue "a" titled "Old", read once, with a
    /// write of the title "Typed" in flight.
    fn typing_refresher(path: &Path) -> (Refresher<Recorder>, Recorder) {
        let open = make_issue("a", "Old", ISSUE_STATUS_OPEN.to_string());
        let (read, _store) = changing_read(vec![open.clone()]);
        let (refresher, sink) = recording_refresher_with(path, read);
        read_once(&refresher);
        sink.take();
        let mut typed = open.row();
        typed.title = "Typed".to_string();
        refresher.begin_write(typed);
        (refresher, sink)
    }

    /// C3: a deleted issue leaves the view at once and takes its
    /// pending row along.
    #[test]
    fn a_deleted_issue_leaves_the_view_at_once() {
        let (refresher, sink) = typing_refresher(Path::new("/repo-pending-deleted"));
        sink.take();
        refresher.note_deleted("a");
        let events = sink.take();
        assert_eq!(events[0].1["deleted"], serde_json::json!(["a"]));
        assert_eq!(events[0].1["pending"], serde_json::json!([]));
        assert!(refresher.inner.lock_view().is_empty());
    }

    /// C3: a refused write gives the confirmed row back at once,
    /// without a read.
    #[test]
    fn a_refused_write_shows_the_confirmed_row_again() {
        let path = Path::new("/repo-pending-refused");
        let (refresher, sink) = typing_refresher(path);
        refresher.end_write("a", true, WriteEnd::Refused);
        let events = sink.take();
        assert_eq!(events.len(), 2, "{events:?}");
        assert_eq!(titles(&events[1].1), ["Old"]);
        assert_eq!(events[1].1["pending"], serde_json::json!([]));
        assert!(refresher.inner.lock_view().is_empty());
    }

    /// C3: a write without an answer keeps its row; the next read
    /// decides. Here it did not commit, and nothing else changed, so
    /// the confirmed row has to go out without a diff.
    #[test]
    fn an_unclear_write_is_settled_by_the_next_read() {
        let path = Path::new("/repo-pending-unclear");
        let (refresher, sink) = typing_refresher(path);
        crate::beads::read_share::bump_generation(path);
        refresher.end_write("a", true, WriteEnd::Unclear);
        settle(&refresher);
        let events = sink.take();
        assert_eq!(events.len(), 2, "{events:?}");
        assert_eq!(titles(&events[0].1), ["Typed"]);
        assert_eq!(titles(&events[1].1), ["Old"], "the read did not see it");
        let revisions: Vec<u64> = events
            .iter()
            .map(|(_, e)| e["revision"].as_u64().unwrap())
            .collect();
        assert_eq!(revisions[1], revisions[0] + 1, "no gap for the frontend");
        assert!(refresher.inner.lock_view().is_empty());
    }

    /// I1: a batch says when its read was asked for, started and
    /// answered, and when it left Rust, in that order.
    #[test]
    fn a_batch_carries_the_stages_of_its_read() {
        let open = vec![make_issue("beads-1", "Keep", ISSUE_STATUS_OPEN.to_string())];
        let (read, _reads, _gate) = counting_read(open, |_| false, |_| false);
        let (refresher, sink) = recording_refresher_with(Path::new("/repo-timing"), read);
        refresher.request(ChangeSignal::Touched);
        assert!(wait_until(Duration::from_secs(5), || !refresher
            .inner
            .lock_queue()
            .running));
        let events = sink.take();
        assert_eq!(events.len(), 1, "{events:?}");
        let timing = &events[0].1["timing"];
        let at = |stage: &str| timing[stage].as_u64().unwrap_or_default();
        assert!(at("requestedAt") > 1_700_000_000_000, "{timing}");
        assert!(at("requestedAt") <= at("readStartedAt"), "{timing}");
        assert!(at("readStartedAt") <= at("readFinishedAt"), "{timing}");
        assert!(at("readFinishedAt") <= at("sentAt"), "{timing}");
        // A resync sends the snapshot again: no read stands behind it.
        assert!(refresher.resync());
        assert!(sink.take()[0].1["timing"].is_null());
    }

    /// B1: a snapshot read at the current generation answers at once.
    #[test]
    fn current_read_answers_from_a_current_snapshot_without_a_read() {
        let open = vec![make_issue("beads-1", "Keep", ISSUE_STATUS_OPEN.to_string())];
        let (read, reads, _gate) = counting_read(open, |_| false, |_| false);
        let (refresher, _sink) = recording_refresher_with(Path::new("/repo-current-1"), read);
        refresher.request(ChangeSignal::Touched);
        assert!(wait_until(Duration::from_secs(5), || refresher
            .view()
            .is_some()
            && !refresher.inner.lock_queue().running));
        let snapshot =
            tauri::async_runtime::block_on(refresher.current_read(Duration::from_secs(5)));
        assert_eq!(snapshot.expect("current snapshot").len(), 1);
        assert_eq!(reads.load(Ordering::SeqCst), 1, "no read of its own");
    }

    /// B1: after a write (a new generation) the snapshot is behind;
    /// the caller gets the watcher's next read, not the old rows.
    #[test]
    fn current_read_waits_for_one_read_after_a_write() {
        let open = vec![make_issue("beads-1", "Keep", ISSUE_STATUS_OPEN.to_string())];
        let path = Path::new("/repo-current-2");
        let (read, reads, _gate) = counting_read(open, |_| false, |_| false);
        let (refresher, _sink) = recording_refresher_with(path, read);
        refresher.request(ChangeSignal::Touched);
        assert!(wait_until(Duration::from_secs(5), || !refresher
            .inner
            .lock_queue()
            .running));
        crate::beads::read_share::bump_generation(path);
        let snapshot =
            tauri::async_runtime::block_on(refresher.current_read(Duration::from_secs(5)));
        assert!(snapshot.is_some());
        assert_eq!(reads.load(Ordering::SeqCst), 2, "exactly one more read");
    }

    /// B1: the list asked for while the watcher's first read runs
    /// waits for that read instead of starting a second one.
    #[test]
    fn current_read_joins_a_read_that_covers_the_call() {
        let open = vec![make_issue("beads-1", "Keep", ISSUE_STATUS_OPEN.to_string())];
        let (read, reads, gate) = counting_read(open, |n| n == 0, |_| false);
        let (refresher, _sink) = recording_refresher_with(Path::new("/repo-current-3"), read);
        // Asked right behind the watcher's first request (the app's
        // start): the read may not even have begun.
        refresher.request(ChangeSignal::Touched);
        let waiter = {
            let refresher = refresher.clone();
            tauri::async_runtime::spawn(async move {
                refresher.current_read(Duration::from_secs(5)).await
            })
        };
        std::thread::sleep(Duration::from_millis(50));
        gate.add_permits(1);
        let snapshot = tauri::async_runtime::block_on(waiter).expect("join");
        assert_eq!(snapshot.expect("snapshot of the running read").len(), 1);
        assert_eq!(reads.load(Ordering::SeqCst), 1, "no second read");
    }

    /// B3: the snapshot answers at once while it is current, and
    /// not at all after a write, until the next read.
    #[test]
    fn current_now_never_waits_and_never_answers_behind_a_write() {
        let open = vec![make_issue("beads-1", "Keep", ISSUE_STATUS_OPEN.to_string())];
        let path = Path::new("/repo-current-5");
        let (read, reads, _gate) = counting_read(open, |_| false, |_| false);
        let (refresher, _sink) = recording_refresher_with(path, read);
        assert!(refresher.current_now().is_none(), "no read yet");
        refresher.request(ChangeSignal::Touched);
        assert!(wait_until(Duration::from_secs(5), || refresher
            .current_now()
            .is_some()));
        crate::beads::read_share::bump_generation(path);
        assert!(refresher.current_now().is_none(), "a write came since");
        assert_eq!(reads.load(Ordering::SeqCst), 1, "it asks for no read");
    }

    /// B1: a failed read answers `None`; the caller reads by itself.
    #[test]
    fn current_read_gives_up_when_the_read_fails() {
        let (read, _reads, _gate) = counting_read(Vec::new(), |_| false, |_| true);
        let (refresher, _sink) = recording_refresher_with(Path::new("/repo-current-4"), read);
        let snapshot =
            tauri::async_runtime::block_on(refresher.current_read(Duration::from_secs(5)));
        assert!(snapshot.is_none());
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
        refresher.inner.fold(open, false);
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
        refresher.inner.fold(issues.clone(), false);

        let events = sink.take();
        assert_eq!(events.len(), 1, "{events:?}");
        let (event, payload) = &events[0];
        assert_eq!(event, WATCHER_BATCH_EVENT);
        assert_eq!(payload["kind"], "baseline");
        assert_eq!(payload["repoPath"], "/repo");
        assert_eq!(payload["upserts"][0]["id"], "beads-1");
        assert_eq!(payload["upserts"][0]["status"], ISSUE_STATUS_CLOSED);
        assert_eq!(payload["upserts"].as_array().map(Vec::len), Some(2));

        refresher.inner.fold(issues, false);
        assert!(sink.take().is_empty(), "an unchanged read must stay silent");
    }

    #[test]
    fn later_reads_ship_only_the_diff() {
        let (refresher, sink) = recording_refresher(Path::new("/repo"));
        refresher.inner.fold(
            vec![make_issue("beads-1", "Flip", ISSUE_STATUS_OPEN.to_string())],
            false,
        );
        sink.take();

        refresher.inner.fold(
            vec![make_issue(
                "beads-1",
                "Flip",
                ISSUE_STATUS_CLOSED.to_string(),
            )],
            false,
        );
        let events = sink.take();
        assert_eq!(events.len(), 1, "{events:?}");
        assert_eq!(events[0].1["kind"], "delta");
        assert_eq!(events[0].1["upserts"][0]["status"], ISSUE_STATUS_CLOSED);
        assert_eq!(events[0].1["categories"]["dependencies"], true);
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
            event == WATCHER_BATCH_EVENT
                && p["kind"] == "baseline"
                && p["upserts"][0]["status"] == ISSUE_STATUS_OPEN
        });
        sink.take();

        run_ok(bd_in(&remote).args(["update", "--quiet", "--status=in_progress", &id]));
        // One poll interval plus a generous allowance for the `bd list`.
        let interval = remote_poll::poll_interval(remote_poll::Activity::Background);
        wait_for_event(&sink, interval + Duration::from_secs(10), |event, p| {
            event == WATCHER_BATCH_EVENT
                && p["upserts"][0]["id"] == id.as_str()
                && p["upserts"][0]["status"] == "in_progress"
        });
        let kinds = batch_kinds(sink.take());
        assert_eq!(kinds, ["delta"]);

        // Polls that find nothing new stay silent.
        std::thread::sleep(interval + Duration::from_secs(1));
        assert!(sink.take().is_empty(), "an idle poll emitted events");

        // A comment from another client moves the comments hash. bd
        // 1.4 also counts it in the list; either way it must arrive.
        run_ok(bd_in(&remote).args(["comment", &id, "from another client"]));
        wait_for_event(&sink, interval + Duration::from_secs(10), |event, p| {
            event == WATCHER_BATCH_EVENT
                && (p["kind"] == "store" || p["upserts"][0]["comment_count"] == 1)
        });
        refresher.inner.stopped.store(true, Ordering::SeqCst);
    }

    /// A folder running `bd serve` on a free port and a second folder
    /// connected to it (`bd connect`). `None` when dolt or bd ≥ 1.5 is
    /// missing.
    struct Served {
        _tmp: TempDir,
        server: PathBuf,
        client: PathBuf,
        id: String,
        _serve: DoltServer,
    }

    fn bd_in(dir: &Path) -> std::process::Command {
        let mut cmd = std::process::Command::new("bd");
        cmd.current_dir(dir).env_remove("BD_SYNC_REMOTE");
        cmd
    }

    fn served_pair(prefix: &str) -> Option<Served> {
        use std::process::{Command, Stdio};
        if which::which("dolt").is_err() || which::which("bd").is_err() {
            eprintln!("SKIP: dolt or bd not on PATH");
            return None;
        }
        let tmp = TempDir::new().expect("tempdir");
        let server = tmp.path().join("server");
        let client = tmp.path().join("client");
        for dir in [&server, &client] {
            fs::create_dir_all(dir).expect("mkdir");
            run_ok(Command::new("git").args(["init", "-q"]).current_dir(dir));
        }
        if !bd_in(&client)
            .args(["connect", "--help"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
        {
            eprintln!("SKIP: this bd has no `bd connect` (needs 1.5)");
            return None;
        }
        run_ok(bd_in(&server).args(["init", "--server", "-p", prefix, "--quiet"]));
        let id = run_ok(bd_in(&server).args(["create", "Served issue", "--silent"]));
        let port = std::net::TcpListener::bind("127.0.0.1:0")
            .and_then(|l| l.local_addr())
            .expect("free port")
            .port();
        let addr = format!("127.0.0.1:{port}");
        let serve = DoltServer(
            bd_in(&server)
                .args(["serve", "--addr", &addr])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .expect("start bd serve"),
        );
        let up_by = Instant::now() + Duration::from_secs(30);
        while std::net::TcpStream::connect(&addr).is_err() {
            assert!(Instant::now() < up_by, "bd serve never listened on {addr}");
            std::thread::sleep(Duration::from_millis(200));
        }
        run_ok(bd_in(&client).args(["connect", &format!("http://{addr}")]));
        assert!(
            is_http_workspace(&client),
            "bd connect must switch to HTTP polling"
        );

        Some(Served {
            _tmp: tmp,
            server,
            client,
            id,
            _serve: serve,
        })
    }

    /// Wave 2027 A1: a `bd connect` workspace has no local database, so
    /// a write by another client reaches Collier only through the HTTP
    /// poll. Server workspace on bd's own Dolt server, `bd serve` in
    /// front of it, a second folder connected to that URL. Ignored by
    /// default (needs `dolt` and bd ≥ 1.5, ~20 s); see
    /// docs/developer/testing.md.
    #[test]
    #[ignore = "needs dolt and bd >= 1.5 on PATH; see docs/developer/testing.md"]
    fn http_poll_reports_a_write_from_another_client() {
        // Keep the whole pair alive: its TempDir and bd serve go with it.
        let Some(served) = served_pair("hp") else {
            return;
        };
        let (server, client, id) = (&served.server, &served.client, &served.id);
        let (refresher, sink) = recording_refresher(client);
        refresher.request(ChangeSignal::Touched);
        spawn_http_poll(refresher.clone());
        wait_for_event(&sink, Duration::from_secs(30), |event, p| {
            event == WATCHER_BATCH_EVENT
                && p["kind"] == "baseline"
                && p["upserts"][0]["id"] == id.as_str()
        });
        sink.take();

        let other = run_ok(bd_in(server).args(["create", "From another client", "--silent"]));
        let interval = remote_poll::poll_interval(remote_poll::Activity::Background);
        wait_for_event(&sink, interval + Duration::from_secs(15), |event, p| {
            event == WATCHER_BATCH_EVENT
                && p["upserts"]
                    .as_array()
                    .is_some_and(|rows| rows.iter().any(|r| r["id"] == other.as_str()))
        });
        refresher.inner.stopped.store(true, Ordering::SeqCst);
    }

    /// Wave 2027 A6: two clients on one bd server. What one client
    /// claims, the other sees as held (`ClaimHeld`, the «Take over»
    /// toast), and taking it over with `take_over` goes through.
    /// Ignored by default like the test above.
    #[test]
    #[ignore = "needs dolt and bd >= 1.5 on PATH; see docs/developer/testing.md"]
    fn http_clients_see_each_others_claims() {
        // Keep the whole pair alive: its TempDir and bd serve go with it.
        let Some(served) = served_pair("hc") else {
            return;
        };
        let (server, client, id) = (&served.server, &served.client, &served.id);
        run_ok(bd_in(server).env("BD_ACTOR", "alice").args([
            "update",
            id,
            "--status",
            "in_progress",
            "--assignee",
            "alice",
        ]));
        let lock = crate::beads::lock::WriteLock::new();
        let cwd = client.to_string_lossy().to_string();
        let mut input = crate::bindings::types::UpdateInput {
            assignee: Some("bob".into()),
            ..Default::default()
        };
        let held = tauri::async_runtime::block_on(crate::beads::mutations::update_via_bd(
            &cwd, id, &input, &lock,
        ));
        match held {
            Err(BdError::ClaimHeld { holder, .. }) => assert_eq!(holder, "alice"),
            other => panic!("expected ClaimHeld from the server, got {other:?}"),
        }
        input.take_over = Some(true);
        let taken = tauri::async_runtime::block_on(crate::beads::mutations::update_via_bd(
            &cwd, id, &input, &lock,
        ))
        .expect("take over");
        assert_eq!(taken.assignee.as_deref(), Some("bob"));
        let seen = run_ok(bd_in(server).args(["show", id, "--json"]));
        assert!(
            seen.contains("\"bob\""),
            "the server keeps the take-over: {seen}"
        );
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
        wait_for_event(&sink, Duration::from_secs(30), |event, p| {
            event == WATCHER_BATCH_EVENT && p["kind"] == "baseline"
        });
        // The baseline read rewrites the manifest it hasn't seen yet,
        // which costs one more (silent) read; let it pass.
        std::thread::sleep(Duration::from_secs(3));
        sink.take();

        run_ok(bd().args(["comments", "add", &id, "added outside Collier"]));
        wait_for_event(&sink, Duration::from_secs(15), |event, p| {
            event == WATCHER_BATCH_EVENT
                && p["upserts"][0]["id"] == id.as_str()
                && p["upserts"][0]["comment_count"] == 1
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
        let names = batch_kinds(sink.take());
        assert_eq!(names[0], "delta", "{names:?}");
        assert!(names[1..].iter().all(|e| e == "store"), "{names:?}");

        // A gate is hidden from `bd list --all`: the write diffs empty
        // and arrives as a `store` batch (Collier-7yt).
        run_ok(bd().args(["create", "Live gate", "-t", "gate", "--silent"]));
        wait_for_event(&sink, Duration::from_secs(15), |event, p| {
            event == WATCHER_BATCH_EVENT && p["kind"] == "store"
        });
        std::thread::sleep(Duration::from_secs(2));
        let names = batch_kinds(sink.take());
        assert!(names.iter().all(|e| e == "store"), "{names:?}");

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

    /// A refresher with a full read over `store` (slow while `slow` is
    /// set) and a quick read that answers `quick` at once.
    fn quick_refresher(
        store: Arc<Mutex<Vec<Issue>>>,
        slow: Arc<AtomicBool>,
        quick: Arc<Mutex<Vec<Issue>>>,
        quick_calls: Arc<std::sync::atomic::AtomicUsize>,
    ) -> (Refresher<Recorder>, Recorder) {
        let read: ReadFn = Box::new(move |_| {
            let issues = store.lock().unwrap().clone();
            let slow = slow.load(Ordering::SeqCst);
            Box::pin(async move {
                if slow {
                    tokio::time::sleep(Duration::from_millis(400)).await;
                }
                Some(issues)
            })
        });
        let quick: QuickFn = Box::new(move |_, since| {
            assert!(since.ends_with('Z'), "RFC 3339 in UTC: {since}");
            quick_calls.fetch_add(1, Ordering::SeqCst);
            let changed = quick.lock().unwrap().clone();
            Box::pin(async move { Some(changed) })
        });
        test_refresher(read, Some(quick))
    }

    /// A refresher on `/repo` with `read` and `quick`, and its sink.
    fn test_refresher(read: ReadFn, quick: Option<QuickFn>) -> (Refresher<Recorder>, Recorder) {
        let sink = Recorder::default();
        let refresher = Refresher::new(
            sink.clone(),
            PathBuf::from("/repo"),
            WatcherSnapshot::new(),
            Arc::new(AtomicBool::new(false)),
            read,
            quick,
        );
        (refresher, sink)
    }

    fn many_issues(n: usize) -> Vec<Issue> {
        (0..n)
            .map(|i| make_issue(&format!("beads-{i}"), "old", ISSUE_STATUS_OPEN.to_string()))
            .collect()
    }

    /// Tempo-01 package 2: in a large workspace an updated issue goes
    /// out as soon as the quick read has it, before the full read; the
    /// full read then finds nothing new to send.
    #[test]
    fn a_quick_read_shows_an_update_before_the_full_read() {
        use std::sync::atomic::AtomicUsize;
        let issues = many_issues(QUICK_READ_MIN_ISSUES);
        let mut updated = issues.clone();
        updated[5].title = "new".into();
        let store = Arc::new(Mutex::new(issues));
        let slow = Arc::new(AtomicBool::new(false));
        let quick = Arc::new(Mutex::new(vec![updated[5].clone()]));
        let calls = Arc::new(AtomicUsize::new(0));
        let (refresher, sink) = quick_refresher(
            Arc::clone(&store),
            Arc::clone(&slow),
            quick,
            Arc::clone(&calls),
        );
        read_once(&refresher);
        assert_eq!(batch_kinds(sink.take()), vec!["baseline"]);
        assert_eq!(
            calls.load(Ordering::SeqCst),
            0,
            "no quick read before a full one"
        );

        *store.lock().unwrap() = updated;
        slow.store(true, Ordering::SeqCst);
        let started = refresher.inner.reads_started.load(Ordering::SeqCst);
        refresher.request(ChangeSignal::Touched);
        assert!(wait_until(Duration::from_secs(2), || !sink
            .0
            .lock()
            .unwrap()
            .is_empty()));
        assert_eq!(
            refresher.inner.reads_done.load(Ordering::SeqCst),
            started,
            "the update went out before the full read ended"
        );
        settle(&refresher);
        let events = sink.take();
        assert_eq!(events.len(), 1, "the full read confirmed, sent nothing new");
        assert_eq!(titles(&events[0].1), vec!["new"]);
        // Timed like a full read, so the diagnostics measure the quick
        // path (Codex on PR 371).
        let timing = &events[0].1["timing"];
        let at = |key: &str| timing[key].as_u64().expect("quick batch is timed");
        assert!(at("requestedAt") <= at("readStartedAt"));
        assert!(at("readStartedAt") <= at("readFinishedAt"));
        assert!(at("readFinishedAt") <= at("sentAt"));
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        refresher.stop();
    }

    /// A refresher with a scripted targeted reader (package 3); the
    /// full reads are counted.
    fn targeted_refresher(
        store: Arc<Mutex<Vec<Issue>>>,
        answer: Arc<Mutex<Option<TargetedAnswer>>>,
        full_reads: Arc<std::sync::atomic::AtomicUsize>,
    ) -> (Refresher<Recorder>, Recorder) {
        let read: ReadFn = Box::new(move |_| {
            let issues = store.lock().unwrap().clone();
            let full_reads = Arc::clone(&full_reads);
            Box::pin(async move {
                full_reads.fetch_add(1, Ordering::SeqCst);
                Some(issues)
            })
        });
        let (refresher, sink) = test_refresher(read, None);
        let targeted: TargetedFn = Box::new(move |_, _| {
            let answer = answer.lock().unwrap().clone();
            Box::pin(async move { answer })
        });
        assert!(refresher.inner.targeted.set(targeted).is_ok());
        (refresher, sink)
    }

    /// Tempo-02 package 3: a comment written on the server reaches the
    /// row's count without a full read; the row's batch is what makes
    /// the open detail reload its comments, as after a full read.
    #[test]
    fn a_comment_change_is_read_without_the_whole_list() {
        use std::sync::atomic::AtomicUsize;
        let issues = many_issues(QUICK_READ_MIN_ISSUES);
        let store = Arc::new(Mutex::new(issues));
        let counts = std::collections::HashMap::from([("beads-7".to_owned(), 3)]);
        let answer = Arc::new(Mutex::new(Some(TargetedAnswer::CommentCounts(counts))));
        let full = Arc::new(AtomicUsize::new(0));
        let (refresher, sink) = targeted_refresher(Arc::clone(&store), answer, Arc::clone(&full));
        read_once(&refresher);
        sink.take();
        assert_eq!(full.load(Ordering::SeqCst), 1);

        refresher.request_targeted(remote_poll::Targeted::Comments);
        settle(&refresher);
        assert_eq!(full.load(Ordering::SeqCst), 1, "no second full read");
        let events = sink.take();
        assert_eq!(events.len(), 1);
        let upserts = events[0].1["upserts"].as_array().expect("upserts");
        assert_eq!(upserts.len(), 1);
        assert_eq!(upserts[0]["id"], "beads-7");
        assert_eq!(upserts[0]["comment_count"], 3);
        assert_eq!(refresher.inner.last_success.load(Ordering::SeqCst), 2);
        refresher.stop();
    }

    /// When the targeted answer doesn't add up (a deleted issue), the
    /// same pass reads the whole list.
    #[test]
    fn a_targeted_read_that_does_not_add_up_reads_in_full() {
        use std::sync::atomic::AtomicUsize;
        let issues = many_issues(QUICK_READ_MIN_ISSUES);
        let store = Arc::new(Mutex::new(issues.clone()));
        let answer = Arc::new(Mutex::new(Some(TargetedAnswer::Issues {
            changed: Vec::new(),
            total: u64::try_from(QUICK_READ_MIN_ISSUES - 1).unwrap(),
        })));
        let full = Arc::new(AtomicUsize::new(0));
        let (refresher, sink) = targeted_refresher(Arc::clone(&store), answer, Arc::clone(&full));
        read_once(&refresher);
        sink.take();
        store.lock().unwrap().pop();

        refresher.request_targeted(remote_poll::Targeted::Issues);
        settle(&refresher);
        assert_eq!(full.load(Ordering::SeqCst), 2, "fell back to a full read");
        let events = sink.take();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].1["deleted"].as_array().map(Vec::len), Some(1));
        refresher.stop();
    }

    /// A small workspace, or one without a targeted reader, reads in
    /// full: the targeted read only pays from the quick-read size on.
    #[test]
    fn small_workspaces_read_in_full_even_when_one_table_moved() {
        use std::sync::atomic::AtomicUsize;
        let store = Arc::new(Mutex::new(many_issues(10)));
        let answer = Arc::new(Mutex::new(Some(TargetedAnswer::CommentCounts(
            std::collections::HashMap::new(),
        ))));
        let full = Arc::new(AtomicUsize::new(0));
        let (refresher, _sink) = targeted_refresher(store, answer, Arc::clone(&full));
        read_once(&refresher);
        refresher.request_targeted(remote_poll::Targeted::Comments);
        settle(&refresher);
        assert_eq!(full.load(Ordering::SeqCst), 2);
        refresher.stop();
    }

    /// What the quick read cannot see (a comment, a label, a deleted
    /// issue) still comes with the full read after it.
    #[test]
    fn the_full_read_still_brings_what_the_quick_read_misses() {
        use std::sync::atomic::AtomicUsize;
        let issues = many_issues(QUICK_READ_MIN_ISSUES);
        let mut later = issues.clone();
        later.remove(0);
        later[0].comment_count = 1;
        let store = Arc::new(Mutex::new(issues));
        let slow = Arc::new(AtomicBool::new(false));
        let calls = Arc::new(AtomicUsize::new(0));
        let (refresher, sink) = quick_refresher(
            Arc::clone(&store),
            Arc::clone(&slow),
            Arc::new(Mutex::new(Vec::new())),
            Arc::clone(&calls),
        );
        read_once(&refresher);
        sink.take();
        *store.lock().unwrap() = later;
        slow.store(true, Ordering::SeqCst);
        read_once(&refresher);
        let events = sink.take();
        assert_eq!(events.len(), 1, "only the full read's batch");
        assert_eq!(events[0].1["deleted"], serde_json::json!(["beads-0"]));
        assert_eq!(events[0].1["upserts"][0]["comment_count"], 1);
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        refresher.stop();
    }

    /// Below [`QUICK_READ_MIN_ISSUES`] only the full read runs.
    #[test]
    fn small_workspaces_skip_the_quick_read() {
        use std::sync::atomic::AtomicUsize;
        let calls = Arc::new(AtomicUsize::new(0));
        let (refresher, _sink) = quick_refresher(
            Arc::new(Mutex::new(many_issues(10))),
            Arc::new(AtomicBool::new(false)),
            Arc::new(Mutex::new(Vec::new())),
            Arc::clone(&calls),
        );
        read_once(&refresher);
        read_once(&refresher);
        assert_eq!(calls.load(Ordering::SeqCst), 0);
        refresher.stop();
    }

    #[test]
    fn the_quick_read_looks_a_minute_before_the_last_full_read() {
        // 2026-12-26T19:01:00Z
        let at = 1_798_311_660_000;
        assert_eq!(quick_since(at).as_deref(), Some("2026-12-26T19:00:00Z"));
        assert_eq!(quick_since(0).as_deref(), Some("1970-01-01T00:00:00Z"));
    }

    /// Tempo-01 package 2 against real bd: how long after an external
    /// `bd update` the quick read and the full read each have the new
    /// title. Run on purpose on a large seeded workspace:
    /// `COLLIER_QUICK_WS=/tmp/ws10k cargo test --release --lib
    /// quick_read_against_real_bd -- --ignored --nocapture`.
    #[test]
    #[ignore = "needs a large seeded workspace, see the doc comment"]
    fn quick_read_against_real_bd() {
        let Some(ws) = std::env::var_os("COLLIER_QUICK_WS").map(PathBuf::from) else {
            return;
        };
        let sink = Recorder::default();
        let refresher = Refresher::new(
            sink.clone(),
            ws.clone(),
            WatcherSnapshot::new(),
            Arc::new(AtomicBool::new(false)),
            read_via_bd(),
            Some(quick_via_bd()),
        );
        refresher.request(ChangeSignal::Touched);
        assert!(wait_until(Duration::from_secs(60), || refresher
            .inner
            .last_success
            .load(Ordering::SeqCst)
            > 0));
        settle(&refresher);
        sink.take();
        let id = refresher.view().expect("snapshot").rows()[0].id.clone();
        let mut quick_ms = Vec::new();
        let mut full_ms = Vec::new();
        for round in 0..5 {
            let title = format!("quick round {round}");
            let out = std::process::Command::new("bd")
                .args(["update", &id, "--title", &title])
                .current_dir(&ws)
                .env_remove("BD_SYNC_REMOTE")
                .output()
                .expect("bd update");
            assert!(out.status.success());
            let written = Instant::now();
            let done_before = refresher.inner.reads_done.load(Ordering::SeqCst);
            refresher.request(ChangeSignal::Touched);
            assert!(wait_until(Duration::from_secs(30), || sink
                .0
                .lock()
                .unwrap()
                .iter()
                .any(|(_, p)| titles(p).contains(&title))));
            quick_ms.push(written.elapsed().as_millis());
            assert!(wait_until(Duration::from_secs(30), || refresher
                .inner
                .reads_done
                .load(Ordering::SeqCst)
                > done_before));
            settle(&refresher);
            full_ms.push(written.elapsed().as_millis());
            sink.take();
        }
        quick_ms.sort_unstable();
        full_ms.sort_unstable();
        println!("on screen (batch sent) ms: {quick_ms:?}; full read done ms: {full_ms:?}");
        refresher.stop();
    }
}
