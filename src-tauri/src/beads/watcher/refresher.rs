//! Reads, folds into the snapshot and publishes batches. Every read
//! of one watcher runs strictly after the previous one, and each
//! batch carries the watcher session and revision.

use super::*;

/// Destination of the watcher's events: the app's event bus in
/// production, a recorder in tests.
pub(super) trait EventSink: Clone + Send + Sync + 'static {
    fn send<P: Serialize + Clone>(&self, event: &str, payload: P);
}

impl EventSink for AppHandle {
    fn send<P: Serialize + Clone>(&self, event: &str, payload: P) {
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
pub(super) struct Refresher<S: EventSink> {
    pub(super) inner: Arc<RefresherInner<S>>,
}

/// One full read of a workspace's issues; `None` when it failed.
pub(super) type IssueRead = Pin<Box<dyn Future<Output = Option<Vec<Issue>>> + Send>>;

/// How a [`Refresher`] reads the workspace: [`read_via_bd`] in
/// production, a scripted reader in tests.
pub(super) type ReadFn = Box<dyn Fn(PathBuf) -> IssueRead + Send + Sync>;

pub(super) fn read_via_bd() -> ReadFn {
    Box::new(|repo_path| Box::pin(async move { read_issues_via_bd(&repo_path).await }))
}

pub(super) struct RefresherInner<S: EventSink> {
    pub(super) sink: S,
    pub(super) read: ReadFn,
    /// The quick read of updated issues (package 2); `None` turns it off.
    pub(super) quick: Option<QuickFn>,
    /// Targeted reads in server mode (Tempo-02 package 3), set by the
    /// server poll; unset, every read is a full one.
    pub(super) targeted: std::sync::OnceLock<TargetedFn>,
    /// When the last successful full read started (ms since the Unix
    /// epoch, 0: none yet): what the next quick read looks after.
    pub(super) quick_since_ms: std::sync::atomic::AtomicU64,
    pub(super) repo_path: PathBuf,
    pub(super) repo_path_str: String,
    pub(super) snapshot: WatcherSnapshot,
    /// Set when the owning `WatcherHandle` is dropped.
    pub(super) stopped: Arc<AtomicBool>,
    pub(super) queue: Mutex<RefreshQueue>,
    /// The last read failed (e.g. the Dolt server was unreachable).
    /// The server poll then reads again even if no hash moved.
    pub(super) last_read_failed: AtomicBool,
    /// Reads started / finished so far, and a wake-up for
    /// [`Refresher::current_read`] waiters.
    pub(super) reads_started: std::sync::atomic::AtomicU64,
    pub(super) reads_done: std::sync::atomic::AtomicU64,
    pub(super) read_finished: tokio::sync::Notify,
    /// Consecutive failed reads, for the retry backoff.
    pub(super) failures: std::sync::atomic::AtomicU32,
    /// Number of the last read that succeeded (0: none yet).
    pub(super) last_success: std::sync::atomic::AtomicU64,
    /// Wakes everything waiting on this watcher when it stops (C05).
    pub(super) stop: tokio::sync::Notify,
    /// Workspace generation ([`read_share`]) at the start of the read
    /// in flight, and of the read the snapshot comes from.
    pub(super) running_generation: std::sync::atomic::AtomicU64,
    pub(super) snapshot_generation: std::sync::atomic::AtomicU64,
    /// Rows of writes not confirmed yet, laid over every batch (C3).
    /// Held while a batch is built and sent, so folds and writes
    /// reach the frontend in one order.
    pub(super) view: Mutex<PendingWrites>,
}

#[derive(Default)]
pub(super) struct RefreshQueue {
    pub(super) running: bool,
    pub(super) pending: bool,
    /// A store write was signalled since the last read started.
    pub(super) store_write: bool,
    /// When the oldest request not yet read for arrived (ms since the
    /// Unix epoch), for [`watch_batch::BatchTiming`].
    pub(super) requested_at: Option<u64>,
    /// When the read in flight started (ms since the Unix epoch).
    pub(super) read_started_at: Option<u64>,
    /// The next read may be a targeted one (package 3). Any other
    /// request clears it: then the whole list is read.
    pub(super) targeted: Option<remote_poll::Targeted>,
}

/// A refresh asked for while a read is running is covered by that read
/// when it started at most this long ago (Tempo-02 package 1): a write
/// since then is a file event of its own, and the window gains focus
/// at start, right while the watcher's first read runs.
pub(super) const REFRESH_COVERED_MS: u64 = 2_000;

impl<S: EventSink> Refresher<S> {
    pub(super) fn new(
        sink: S,
        repo_path: PathBuf,
        snapshot: WatcherSnapshot,
        stopped: Arc<AtomicBool>,
        read: ReadFn,
        quick: Option<QuickFn>,
    ) -> Self {
        let repo_path_str = repo_path.to_string_lossy().to_string();
        Self {
            inner: Arc::new(RefresherInner {
                sink,
                read,
                quick,
                quick_since_ms: std::sync::atomic::AtomicU64::new(0),
                targeted: std::sync::OnceLock::new(),
                repo_path,
                repo_path_str,
                snapshot,
                stopped,
                queue: Mutex::new(RefreshQueue::default()),
                last_read_failed: AtomicBool::new(false),
                reads_started: std::sync::atomic::AtomicU64::new(0),
                reads_done: std::sync::atomic::AtomicU64::new(0),
                read_finished: tokio::sync::Notify::new(),
                failures: std::sync::atomic::AtomicU32::new(0),
                last_success: std::sync::atomic::AtomicU64::new(0),
                stop: tokio::sync::Notify::new(),
                running_generation: std::sync::atomic::AtomicU64::new(0),
                snapshot_generation: std::sync::atomic::AtomicU64::new(0),
                view: Mutex::new(PendingWrites::default()),
            }),
        }
    }

    pub(super) fn is_stopped(&self) -> bool {
        self.inner.stopped.load(Ordering::SeqCst)
    }

    /// Stop this watcher: a running read is dropped (its bd process
    /// killed unless another caller shares it), the server poll and
    /// any retry wake up and exit (C05).
    pub(super) fn stop(&self) {
        self.inner.stopped.store(true, Ordering::SeqCst);
        self.inner.stop.notify_waiters();
    }

    /// Resolves once the watcher is stopped.
    pub(super) async fn until_stopped(&self) {
        self.inner.until_stopped().await;
    }

    /// Reads started and the last one that succeeded, for the poll.
    pub(super) fn progress(&self) -> remote_poll::ReadProgress {
        remote_poll::ReadProgress {
            started: self.inner.reads_started.load(Ordering::SeqCst),
            last_success: self.inner.last_success.load(Ordering::SeqCst),
        }
    }

    /// See [`WatcherState::view`].
    pub(super) fn view(&self) -> Option<Arc<watch_batch::Snapshot>> {
        if self.is_stopped() || self.last_read_failed() {
            return None;
        }
        self.inner.snapshot.current()
    }

    /// Whether the last finished read failed and should be retried.
    pub(super) fn last_read_failed(&self) -> bool {
        self.inner.last_read_failed.load(Ordering::SeqCst)
    }

    /// Re-read the workspace as soon as no other read is in flight.
    /// A [`ChangeSignal::StoreWrite`] is reported as
    /// a `store` batch by the next read if it diffs empty.
    pub(super) fn request(&self, signal: ChangeSignal) {
        self.request_read(signal, None);
    }

    /// A store write that a targeted read can cover (package 3). With
    /// a read already running it waits for a full read instead: what
    /// moved meanwhile is no longer known.
    pub(super) fn request_targeted(&self, kind: remote_poll::Targeted) {
        self.request_read(ChangeSignal::StoreWrite, Some(kind));
    }

    fn request_read(&self, signal: ChangeSignal, targeted: Option<remote_poll::Targeted>) {
        if self.is_stopped() {
            return;
        }
        // Something changed on disk: reads started before must not be
        // shared with reads asked for from now on (C02).
        crate::beads::read_share::bump_generation(&self.inner.repo_path);
        let mut queue = self.inner.lock_queue();
        queue.store_write |= signal == ChangeSignal::StoreWrite;
        queue.requested_at.get_or_insert_with(unix_ms);
        if queue.running {
            queue.targeted = None;
            queue.pending = true;
            return;
        }
        queue.targeted = targeted;
        queue.running = true;
        self.inner.mark_read_generation();
        drop(queue);
        let inner = Arc::clone(&self.inner);
        tauri::async_runtime::spawn(inner.run());
    }
}

impl<S: EventSink> Refresher<S> {
    /// A read asked for without a change signal (window focus, a view
    /// that loads): like [`Self::request`], unless a read is running
    /// that started within [`REFRESH_COVERED_MS`] and none is queued.
    pub(super) fn refresh(&self) {
        {
            let queue = self.inner.lock_queue();
            let recent = queue
                .read_started_at
                .is_some_and(|at| unix_ms().saturating_sub(at) <= REFRESH_COVERED_MS);
            if queue.running && !queue.pending && recent {
                return;
            }
        }
        self.request(ChangeSignal::Touched);
    }

    /// The snapshot if it is current right now (see
    /// [`Refresher::current_read`]), without waiting or reading.
    /// For answers a single cheap bd call gives as well: when a write
    /// or change signal came since the snapshot's read, the caller
    /// asks bd instead of waiting for the next full read.
    pub(super) fn current_now(&self) -> Option<Arc<watch_batch::Snapshot>> {
        let inner = &self.inner;
        let want = crate::beads::read_share::current_generation(&inner.repo_path);
        let current = inner.last_success.load(Ordering::SeqCst) > 0
            && inner.snapshot_generation.load(Ordering::SeqCst) >= want;
        if !current {
            return None;
        }
        self.view()
    }

    /// The snapshot, once it is current: read at the workspace
    /// generation of this call or later, so it holds every write and
    /// change signal known now (Native-02 B1). Answers at once when
    /// the snapshot is current, waits for a read in flight or queued
    /// that covers the call, and asks for one read otherwise. `None`
    /// when that read failed, the watcher stopped or `timeout` passed;
    /// the caller then reads by itself.
    pub(super) async fn current_read(
        &self,
        timeout: Duration,
    ) -> Option<Arc<watch_batch::Snapshot>> {
        let inner = &self.inner;
        let want = crate::beads::read_share::current_generation(&inner.repo_path);
        let wait = async {
            loop {
                let notified = inner.read_finished.notified();
                if inner.last_success.load(Ordering::SeqCst) > 0
                    && inner.snapshot_generation.load(Ordering::SeqCst) >= want
                    && !self.last_read_failed()
                {
                    return true;
                }
                let covered = {
                    let queue = inner.lock_queue();
                    queue.pending
                        || (queue.running
                            && inner.running_generation.load(Ordering::SeqCst) >= want)
                };
                if !covered {
                    self.request(ChangeSignal::Touched);
                }
                notified.await;
                if self.is_stopped() || self.last_read_failed() {
                    return false;
                }
            }
        };
        if self.is_stopped() || !tokio::time::timeout(timeout, wait).await.ok()? {
            return None;
        }
        inner.snapshot.current()
    }

    /// Send the current snapshot again as a baseline, without a bd
    /// call (B04: the frontend saw a gap in the revisions).
    pub(super) fn resync(&self) -> bool {
        let Some(snapshot) = self.inner.snapshot.current() else {
            // No baseline yet: the first read will send one.
            self.request(ChangeSignal::Touched);
            return false;
        };
        let mut view = self.inner.lock_view();
        // Taken again under the lock: a write may just have moved it.
        let snapshot = self.inner.snapshot.current().unwrap_or(snapshot);
        let mut batch = watch_batch::baseline_batch(&snapshot, &self.inner.repo_path_str);
        view.cover(&mut batch);
        self.inner.send_batch(batch);
        true
    }

    /// A write to an issue starts; `row` is what the user should see
    /// until it is confirmed. Goes out at once (C3).
    pub(super) fn begin_write(&self, row: IssueRow) {
        let mut view = self.inner.lock_view();
        view.begin(row.clone());
        self.inner.send_view(&mut view, vec![row]);
    }

    /// A command deleted issue `id`: tell the frontend now, the next
    /// read confirms it.
    pub(super) fn note_deleted(&self, id: &str) {
        {
            let mut view = self.inner.lock_view();
            if let Some(snapshot) = self.inner.snapshot.advance() {
                let mut batch =
                    watch_batch::view_batch(&snapshot, &self.inner.repo_path_str, Vec::new());
                batch.deleted.push(id.to_string());
                view.cover(&mut batch);
                self.inner.send_batch(batch);
            }
        }
        self.request(ChangeSignal::Touched);
    }

    /// A write to `id` ended. `began` says whether
    /// [`Self::begin_write`] was called for it.
    pub(super) fn end_write(&self, id: &str, began: bool, end: WriteEnd) {
        let refused = end == WriteEnd::Refused;
        {
            let generation = crate::beads::read_share::current_generation(&self.inner.repo_path);
            let mut view = self.inner.lock_view();
            match view.end(id, began, end, generation) {
                Ended::Show(row) => self.inner.send_view(&mut view, vec![*row]),
                Ended::Confirmed => {
                    let row = self
                        .inner
                        .snapshot
                        .current()
                        .and_then(|s| s.get(id).map(|i| i.row()));
                    self.inner.send_view(&mut view, row.into_iter().collect());
                }
                Ended::Nothing => {}
            }
        }
        if !refused {
            // The read that confirms it.
            self.request(ChangeSignal::Touched);
        }
    }
}

impl<S: EventSink> RefresherInner<S> {
    pub(super) fn lock_queue(&self) -> std::sync::MutexGuard<'_, RefreshQueue> {
        self.queue.lock().expect("refresh queue poisoned")
    }

    pub(super) fn lock_view(&self) -> std::sync::MutexGuard<'_, PendingWrites> {
        self.view.lock().expect("pending writes poisoned")
    }

    /// Send `rows` as a change of the view alone, under the next
    /// revision. Nothing before the first read: the frontend has no
    /// rows yet, and the baseline will be covered.
    fn send_view(&self, view: &mut PendingWrites, rows: Vec<IssueRow>) {
        let Some(snapshot) = self.snapshot.advance() else {
            return;
        };
        let mut batch = watch_batch::view_batch(&snapshot, &self.repo_path_str, rows);
        view.cover(&mut batch);
        self.send_batch(batch);
    }

    pub(super) async fn until_stopped(&self) {
        loop {
            let notified = self.stop.notified();
            if self.stopped.load(Ordering::SeqCst) {
                return;
            }
            notified.await;
        }
    }

    pub(super) async fn run(self: Arc<Self>) {
        loop {
            // Taken before the read, so a write signalled during it is
            // reported by the read it queues.
            let (store_write, requested_at, targeted) = {
                let mut queue = self.lock_queue();
                queue.read_started_at = Some(unix_ms());
                (
                    std::mem::take(&mut queue.store_write),
                    queue.requested_at.take(),
                    queue.targeted.take(),
                )
            };
            let read_started_at = unix_ms();
            let seq = stats::next_reconcile_seq();
            let number = self.reads_started.fetch_add(1, Ordering::SeqCst) + 1;
            let generation = self.running_generation.load(Ordering::SeqCst);
            let read_started = Instant::now();
            let targeted = targeted.and_then(|kind| self.targeted_read(kind));
            let is_targeted = targeted.is_some();
            let (read, quick) = match targeted {
                Some(read) => (read, None),
                None => ((self.read)(self.repo_path.clone()), self.quick_read()),
            };
            let requested = requested_at.unwrap_or(read_started_at);
            let Some(issues) = self.await_read(read, quick, requested).await else {
                // Stopped mid-read: drop it, send nothing.
                self.reads_done.store(number, Ordering::SeqCst);
                self.read_finished.notify_waiters();
                self.lock_queue().running = false;
                return;
            };
            let read_ms = elapsed_ms(read_started);
            self.last_read_failed
                .store(issues.is_none(), Ordering::SeqCst);
            if !self.stopped.load(Ordering::SeqCst) {
                let folded = match issues {
                    Some(issues) => {
                        self.failures.store(0, Ordering::SeqCst);
                        let timing = ReadTiming {
                            requested_at: requested_at.unwrap_or(read_started_at),
                            read_started_at,
                            read_finished_at: unix_ms(),
                        };
                        let folded =
                            self.fold_timed(issues, store_write, Some(timing), Some(generation));
                        self.snapshot_generation.store(generation, Ordering::SeqCst);
                        self.last_success.store(number, Ordering::SeqCst);
                        self.quick_since_ms.store(read_started_at, Ordering::SeqCst);
                        if let Some(snapshot) = self.snapshot.current() {
                            crate::beads::start_cache::confirmed(
                                &self.repo_path_str,
                                move || snapshot.owned_rows(),
                                false,
                            );
                        }
                        folded
                    }
                    None => {
                        // A failed read must not be diffed as "every
                        // issue was deleted": keep the baseline and
                        // its revision, keep the store-write reason
                        // for the retry (C04), and retry with backoff.
                        {
                            let mut queue = self.lock_queue();
                            queue.store_write |= store_write;
                            // The retry still answers the first request.
                            queue.requested_at = requested_at.or(queue.requested_at);
                        }
                        self.schedule_retry();
                        Folded::failed()
                    }
                };
                stats::record_reconcile(stats::ReconcileSample {
                    seq,
                    kind: if is_targeted {
                        stats::ReconcileKind::TargetedRead
                    } else {
                        stats::ReconcileKind::FullRead
                    },
                    outcome: folded.outcome,
                    read_ms,
                    diff_ms: folded.diff_ms,
                    batch_size: folded.batch_size,
                    issues: folded.issues,
                });
            }
            self.reads_done.store(number, Ordering::SeqCst);
            self.read_finished.notify_waiters();
            let mut queue = self.lock_queue();
            if !queue.pending || self.stopped.load(Ordering::SeqCst) {
                queue.running = false;
                return;
            }
            queue.pending = false;
            self.mark_read_generation();
        }
    }

    /// Note the workspace generation the next read starts at. Called
    /// with the queue locked, where a read is claimed, so
    /// [`Refresher::current_read`] never sees a claimed read with the
    /// generation of the one before (and asks for a needless read).
    fn mark_read_generation(&self) {
        let generation = crate::beads::read_share::current_generation(&self.repo_path);
        self.running_generation.store(generation, Ordering::SeqCst);
    }

    /// Retry a failed read after 2 s, doubling per consecutive
    /// failure up to 60 s. A change signal meanwhile reads at once.
    pub(super) fn schedule_retry(self: &Arc<Self>) {
        let failures = self.failures.fetch_add(1, Ordering::SeqCst);
        let delay = Duration::from_secs((2u64 << failures.min(5)).min(60));
        let inner = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            tokio::select! {
                () = tokio::time::sleep(delay) => {}
                () = inner.until_stopped() => return,
            }
            if inner.stopped.load(Ordering::SeqCst) {
                return;
            }
            Refresher { inner }.request(ChangeSignal::Touched);
        });
    }

    /// [`Self::fold_timed`] without timed stages.
    #[cfg(test)]
    pub(super) fn fold(&self, issues: Vec<Issue>, store_write: bool) -> Folded {
        self.fold_timed(issues, store_write, None, None)
    }

    /// Fold one full read into the baseline and send the batch it
    /// produced, if any, with the read's timed stages (I1). Reports
    /// what it did, for the diagnostics.
    pub(super) fn fold_timed(
        &self,
        issues: Vec<Issue>,
        store_write: bool,
        timing: Option<ReadTiming>,
        confirm: Option<u64>,
    ) -> Folded {
        let repo_path = &self.repo_path_str;
        let mut view = self.lock_view();
        let count = u32::try_from(issues.len()).unwrap_or(u32::MAX);
        let diff_started = Instant::now();
        let folded = self.snapshot.fold(repo_path, issues, store_write);
        let diff_ms = elapsed_ms(diff_started);
        // Writes this read has seen are confirmed: their rows come off
        // the view. Where the confirmed row differs from the one shown
        // and the diff doesn't carry it, it is sent along.
        let confirmed = confirm.map_or_else(Vec::new, |generation| view.confirmed_by(generation));
        let mut settled: Vec<IssueRow> = confirmed
            .into_iter()
            .filter_map(|shown| {
                let row = folded.snapshot.get(&shown.id)?.row();
                (row != shown).then_some(row)
            })
            .collect();
        let batch = match folded.batch {
            Some(mut batch) => {
                settled.retain(|row| !batch.upserts.iter().any(|sent| sent.id == row.id));
                batch.upserts.append(&mut settled);
                Some(batch)
            }
            None if settled.is_empty() => None,
            None => self
                .snapshot
                .advance()
                .map(|snapshot| watch_batch::view_batch(&snapshot, repo_path, settled)),
        };
        let Some(mut batch) = batch else {
            log::debug!("beads watcher read for {repo_path}: no change against the baseline");
            return Folded {
                outcome: stats::ReconcileOutcome::Unchanged,
                diff_ms,
                batch_size: 0,
                issues: count,
            };
        };
        let outcome = if batch.kind == watch_batch::BatchKind::Baseline && folded.changes == 0 {
            stats::ReconcileOutcome::Baseline
        } else {
            stats::ReconcileOutcome::Changed
        };
        log::debug!(
            "beads watcher batch for {repo_path}: {:?} r{} with {} changes",
            batch.kind,
            batch.revision,
            folded.changes
        );
        batch.timing = timing.map(|read| watch_batch::BatchTiming {
            requested_at: read.requested_at,
            read_started_at: read.read_started_at,
            read_finished_at: read.read_finished_at,
            sent_at: unix_ms(),
        });
        view.cover(&mut batch);
        self.send_batch(batch);
        Folded {
            outcome,
            diff_ms,
            batch_size: u32::try_from(folded.changes).unwrap_or(u32::MAX),
            issues: count,
        }
    }
}

impl<S: EventSink> RefresherInner<S> {
    /// Send a batch and count it per kind for the diagnostics.
    pub(super) fn send_batch(&self, batch: watch_batch::WatcherBatch) {
        let kind = match batch.kind {
            watch_batch::BatchKind::Baseline => "baseline",
            watch_batch::BatchKind::Delta => "delta",
            watch_batch::BatchKind::Store => "store",
        };
        stats::record_watcher_event(&format!("batch:{kind}"));
        self.sink.send(WATCHER_BATCH_EVENT, batch);
    }
}

/// The timed stages of one read, before its batch exists.
#[derive(Debug, Clone, Copy)]
pub(super) struct ReadTiming {
    pub(super) requested_at: u64,
    pub(super) read_started_at: u64,
    pub(super) read_finished_at: u64,
}

/// Now, in milliseconds since the Unix epoch.
pub(super) fn unix_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| {
            u64::try_from(since.as_millis()).unwrap_or(u64::MAX)
        })
}

/// The one event a watcher sends per reconciliation.
pub const WATCHER_BATCH_EVENT: &str = "beads-watcher-batch";

/// What one [`RefresherInner::fold`] did, for the diagnostics.
pub(super) struct Folded {
    pub(super) outcome: stats::ReconcileOutcome,
    pub(super) diff_ms: u32,
    pub(super) batch_size: u32,
    pub(super) issues: u32,
}

impl Folded {
    pub(super) fn failed() -> Self {
        Self {
            outcome: stats::ReconcileOutcome::Failed,
            diff_ms: 0,
            batch_size: 0,
            issues: 0,
        }
    }
}

pub(super) fn elapsed_ms(since: Instant) -> u32 {
    u32::try_from(since.elapsed().as_millis()).unwrap_or(u32::MAX)
}

/// Read the canonical issue list for `repo_path` via `bd list --all
/// --json`. This is the source of truth for the watcher's diff
/// stage on Dolt-backed workspaces (bd 1.0.x's default since 1.0).
///
/// Why not `.beads/issues.jsonl` (history, bd 1.0.x; bd 1.4 has no
/// JSONL backend at all): bd only rewrites the JSONL export lazily — on `bd create`, on explicit `bd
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
pub(super) async fn read_issues_via_bd(repo_path: &Path) -> Option<Vec<Issue>> {
    use crate::beads::adapter::{source_for, Lane};
    match source_for(repo_path).all(repo_path, Lane::Background).await {
        Ok(issues) => Some(issues),
        Err(e) => {
            log::warn!(
                "read_issues_via_bd: full read failed for {}: {e:?}",
                repo_path.display()
            );
            None
        }
    }
}
