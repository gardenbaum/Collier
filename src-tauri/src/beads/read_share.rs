//! Shared and bounded bd reads (wave Collier-Native-01, C02).
//!
//! Views, the watcher and the server poll often ask for the very same
//! read at the same moment (a burst after a watcher batch, the list
//! the watcher and the main view both load). Identical reads of the
//! same *generation* share one bd process: the key is the canonical
//! workspace, the exact argv and the workspace's generation, which
//! every write (and every change the watcher notices) bumps. A read
//! that starts after a write therefore never joins one that started
//! before it.
//!
//! Only reads go through here; writes, raw commands and sync never
//! do (see `runner::run_bd`). Different reads run in parallel, but at
//! most [`INTERACTIVE_SLOTS`] user-facing and [`BACKGROUND_SLOTS`]
//! background reads at a time, from separate pools, so queued
//! background work can't hold up a view.
//!
//! The bd call runs in its own task. Every caller holds a waiter
//! handle; when the last waiter goes away before the result (all
//! callers cancelled), the task is aborted, which kills the child
//! (`kill_on_drop`). Nothing is cached after a flight lands: a new
//! request starts a new read.

use std::collections::HashMap;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, LazyLock, Mutex};

use tokio::sync::{watch, Semaphore};

use super::runner::BdOutput;
use super::types::{BdError, BdResult};

/// Parallel user-facing reads (views, commands from the UI).
pub const INTERACTIVE_SLOTS: usize = 4;
/// Parallel background reads (watcher re-reads, server polls).
pub const BACKGROUND_SLOTS: usize = 2;

static INTERACTIVE: Semaphore = Semaphore::const_new(INTERACTIVE_SLOTS);
static BACKGROUND: Semaphore = Semaphore::const_new(BACKGROUND_SLOTS);

/// Who is waiting for a read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Priority {
    Interactive,
    Background,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct Key {
    workspace: PathBuf,
    argv: Vec<String>,
    generation: u64,
}

type Shared = Option<BdResult<BdOutput>>;

struct Flight {
    result: watch::Receiver<Shared>,
    waiters: AtomicUsize,
    task: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
}

static FLIGHTS: LazyLock<Mutex<HashMap<Key, Arc<Flight>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
static GENERATIONS: LazyLock<Mutex<HashMap<PathBuf, u64>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// One spelling per physical workspace (`./repo`, `repo/`, a symlink).
fn canonical(cwd: &Path) -> PathBuf {
    std::fs::canonicalize(cwd).unwrap_or_else(|_| cwd.to_path_buf())
}

fn generation(workspace: &Path) -> u64 {
    GENERATIONS
        .lock()
        .map(|g| g.get(workspace).copied().unwrap_or(0))
        .unwrap_or(0)
}

/// The generation of `cwd` now. A read that started at this
/// generation (or a later one) has seen every write and change
/// signal known at the time of the call.
pub fn current_generation(cwd: &Path) -> u64 {
    generation(&canonical(cwd))
}

/// The workspace changed (a write started or finished, or the watcher
/// saw a change): later reads must not join reads started before.
pub fn bump_generation(cwd: &Path) {
    let workspace = canonical(cwd);
    if let Ok(mut g) = GENERATIONS.lock() {
        *g.entry(workspace).or_insert(0) += 1;
    }
}

/// Drops the caller's interest in a flight; the last one aborts it.
struct Waiter {
    key: Key,
    flight: Arc<Flight>,
}

impl Drop for Waiter {
    fn drop(&mut self) {
        // Decide and forget under the `FLIGHTS` lock, where joiners
        // count themselves in: a caller either joins before the count
        // reaches zero and keeps the read alive, or finds no flight
        // and starts its own. It never joins one being aborted.
        let mut flights = FLIGHTS.lock().unwrap_or_else(|p| p.into_inner());
        if self.flight.waiters.fetch_sub(1, Ordering::SeqCst) != 1 {
            return;
        }
        if self.flight.result.borrow().is_some() {
            return;
        }
        if flights
            .get(&self.key)
            .is_some_and(|f| Arc::ptr_eq(f, &self.flight))
        {
            flights.remove(&self.key);
        }
        drop(flights);
        // Everybody cancelled: stop the bd call.
        if let Some(task) = self.flight.task.lock().ok().and_then(|mut t| t.take()) {
            task.abort();
        }
    }
}

fn remove_if_same(key: &Key, flight: &Arc<Flight>) {
    if let Ok(mut flights) = FLIGHTS.lock() {
        if flights.get(key).is_some_and(|f| Arc::ptr_eq(f, flight)) {
            flights.remove(key);
        }
    }
}

/// Run `read` for `argv` in `cwd`, or join an identical read of the
/// same generation already in flight (whatever its priority). `read`
/// only runs when this call starts a new flight, in the pool of
/// `priority`.
pub async fn shared_read<F, Fut>(
    cwd: &Path,
    argv: &[&str],
    priority: Priority,
    read: F,
) -> BdResult<BdOutput>
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = BdResult<BdOutput>> + Send + 'static,
{
    let workspace = canonical(cwd);
    let key = Key {
        generation: generation(&workspace),
        workspace,
        argv: argv.iter().map(|a| (*a).to_owned()).collect(),
    };
    let waiter = join_or_start(key, priority, read);
    let mut rx = waiter.flight.result.clone();
    let outcome = rx
        .wait_for(Option::is_some)
        .await
        .map(|v| v.clone())
        .ok()
        .flatten();
    drop(waiter);
    outcome.unwrap_or_else(|| {
        Err(BdError::IoError {
            message: "shared bd read was cancelled".into(),
        })
    })
}

fn join_or_start<F, Fut>(key: Key, priority: Priority, read: F) -> Waiter
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = BdResult<BdOutput>> + Send + 'static,
{
    let mut flights = FLIGHTS.lock().expect("read flights poisoned");
    if let Some(flight) = flights.get(&key) {
        if flight.result.borrow().is_none() {
            flight.waiters.fetch_add(1, Ordering::SeqCst);
            super::stats::record_shared_read();
            return Waiter {
                key,
                flight: Arc::clone(flight),
            };
        }
    }
    let (tx, rx) = watch::channel(None);
    let flight = Arc::new(Flight {
        result: rx,
        waiters: AtomicUsize::new(1),
        task: Mutex::new(None),
    });
    flights.insert(key.clone(), Arc::clone(&flight));
    drop(flights);

    let call = read();
    let done_key = key.clone();
    let done_flight = Arc::clone(&flight);
    let task = tauri::async_runtime::spawn(async move {
        let pool = match priority {
            Priority::Interactive => &INTERACTIVE,
            Priority::Background => &BACKGROUND,
        };
        let _permit = pool.acquire().await.expect("read pool closed");
        let result = call.await;
        // Forget the flight first: from now on a new request starts
        // a new read, while current waiters still get this result.
        remove_if_same(&done_key, &done_flight);
        let _ = tx.send(Some(result));
    });
    if let Ok(mut slot) = flight.task.lock() {
        *slot = Some(task);
    }
    Waiter { key, flight }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicU32;
    use std::time::Duration;
    use tokio::sync::Notify;

    /// Releases every gated read that started before `open`. Unlike a
    /// bare `Notify::notify_waiters`, a read that has started but not
    /// yet been polled is released too, so a slow runner can't lose
    /// the wake-up and hang the test.
    #[derive(Default)]
    struct Gate {
        notify: Notify,
        opened: std::sync::atomic::AtomicU64,
    }

    impl Gate {
        fn new() -> Self {
            Self::default()
        }

        fn notify_waiters(&self) {
            self.opened.fetch_add(1, Ordering::SeqCst);
            self.notify.notify_waiters();
        }

        async fn wait_from(&self, generation: u64) {
            loop {
                let notified = self.notify.notified();
                tokio::pin!(notified);
                notified.as_mut().enable();
                if self.opened.load(Ordering::SeqCst) > generation {
                    return;
                }
                notified.await;
            }
        }
    }

    fn ok(n: u32) -> BdResult<BdOutput> {
        Ok(BdOutput::Text {
            value: n.to_string(),
        })
    }

    /// A read that counts its starts and waits for `gate`.
    fn gated(
        starts: &Arc<AtomicU32>,
        gate: &Arc<Gate>,
    ) -> impl FnOnce() -> std::pin::Pin<Box<dyn Future<Output = BdResult<BdOutput>> + Send>> {
        let starts = Arc::clone(starts);
        let gate = Arc::clone(gate);
        move || {
            let n = starts.fetch_add(1, Ordering::SeqCst) + 1;
            let generation = gate.opened.load(Ordering::SeqCst);
            Box::pin(async move {
                gate.wait_from(generation).await;
                ok(n)
            })
        }
    }

    fn tmp() -> tempfile::TempDir {
        tempfile::TempDir::new().expect("tempdir")
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn twenty_identical_reads_start_one_process() {
        let dir = tmp();
        let starts = Arc::new(AtomicU32::new(0));
        let gate = Arc::new(Gate::new());
        let mut joins = Vec::new();
        for _ in 0..20 {
            let (path, starts, gate) = (dir.path().to_path_buf(), starts.clone(), gate.clone());
            joins.push(tokio::spawn(async move {
                shared_read(
                    &path,
                    &["list", "--json"],
                    Priority::Interactive,
                    gated(&starts, &gate),
                )
                .await
            }));
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
        gate.notify_waiters();
        for join in joins {
            assert_eq!(join.await.unwrap(), ok(1));
        }
        assert_eq!(starts.load(Ordering::SeqCst), 1);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn other_workspaces_filters_and_generations_stay_apart() {
        let (a, b) = (tmp(), tmp());
        let starts = Arc::new(AtomicU32::new(0));
        let gate = Arc::new(Gate::new());
        let spawn = |path: PathBuf, argv: &'static [&'static str]| {
            let (starts, gate) = (starts.clone(), gate.clone());
            tokio::spawn(async move {
                shared_read(&path, argv, Priority::Interactive, gated(&starts, &gate)).await
            })
        };
        let j1 = spawn(a.path().to_path_buf(), &["list", "--json"]);
        let j2 = spawn(b.path().to_path_buf(), &["list", "--json"]);
        let j3 = spawn(
            a.path().to_path_buf(),
            &["list", "--status", "open", "--json"],
        );
        tokio::time::sleep(Duration::from_millis(30)).await;
        // A write: a read after it must not join the one before.
        bump_generation(a.path());
        let j4 = spawn(a.path().to_path_buf(), &["list", "--json"]);
        tokio::time::sleep(Duration::from_millis(30)).await;
        assert_eq!(starts.load(Ordering::SeqCst), 4);
        for _ in 0..3 {
            gate.notify_waiters();
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        for j in [j1, j2, j3, j4] {
            j.await.unwrap().expect("read");
        }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn cancelling_first_and_last_waiter() {
        let dir = tmp();
        let starts = Arc::new(AtomicU32::new(0));
        let gate = Arc::new(Gate::new());
        let path = dir.path().to_path_buf();
        let start = |starts: &Arc<AtomicU32>, gate: &Arc<Gate>| {
            let (path, starts, gate) = (path.clone(), starts.clone(), gate.clone());
            tokio::spawn(async move {
                shared_read(
                    &path,
                    &["show", "x"],
                    Priority::Interactive,
                    gated(&starts, &gate),
                )
                .await
            })
        };
        let first = start(&starts, &gate);
        tokio::time::sleep(Duration::from_millis(20)).await;
        let second = start(&starts, &gate);
        tokio::time::sleep(Duration::from_millis(20)).await;
        // The first waiter gives up; the read goes on for the second.
        first.abort();
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert_eq!(flights_in_progress_for(&path), 1);
        gate.notify_waiters();
        assert_eq!(second.await.unwrap(), ok(1));

        // The last waiter gives up: the flight is gone, a new request
        // starts a new read.
        let lone = start(&starts, &gate);
        tokio::time::sleep(Duration::from_millis(20)).await;
        lone.abort();
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert_eq!(flights_in_progress_for(&path), 0);
        let again = start(&starts, &gate);
        tokio::time::sleep(Duration::from_millis(20)).await;
        gate.notify_waiters();
        assert_eq!(again.await.unwrap(), ok(3));
    }

    /// A caller that joins while the last other waiter cancels never
    /// gets that cancellation: it keeps the read or starts its own.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn joining_while_the_last_waiter_cancels_is_never_cancelled() {
        let dir = tmp();
        let path = dir.path().to_path_buf();
        for round in 0..200u32 {
            let argv: &'static [&'static str] = &["list", "--race", "--json"];
            let starts = Arc::new(AtomicU32::new(0));
            let gate = Arc::new(Gate::new());
            let lone = {
                let (path, starts, gate) = (path.clone(), starts.clone(), gate.clone());
                tokio::spawn(async move {
                    shared_read(&path, argv, Priority::Interactive, gated(&starts, &gate)).await
                })
            };
            tokio::time::sleep(Duration::from_micros(200 + u64::from(round % 7) * 50)).await;
            let joiner = {
                let (path, starts, gate) = (path.clone(), starts.clone(), gate.clone());
                tokio::spawn(async move {
                    shared_read(&path, argv, Priority::Interactive, gated(&starts, &gate)).await
                })
            };
            lone.abort();
            while !joiner.is_finished() {
                gate.notify_waiters();
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
            assert!(joiner.await.unwrap().is_ok(), "round {round}");
        }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn errors_reach_every_waiter_and_are_not_kept() {
        let dir = tmp();
        let path = dir.path().to_path_buf();
        let fail = || async {
            tokio::time::sleep(Duration::from_millis(30)).await;
            Err(BdError::Timeout { seconds: 1 })
        };
        let (a, b) = tokio::join!(
            shared_read(&path, &["ready", "--json"], Priority::Background, fail),
            shared_read(&path, &["ready", "--json"], Priority::Background, fail),
        );
        assert_eq!(a, Err(BdError::Timeout { seconds: 1 }));
        assert_eq!(b, a);
        let after = shared_read(
            &path,
            &["ready", "--json"],
            Priority::Background,
            || async { ok(9) },
        )
        .await;
        assert_eq!(after, ok(9));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn background_reads_cannot_take_interactive_slots() {
        let dir = tmp();
        let gate = Arc::new(Gate::new());
        let running = Arc::new(AtomicU32::new(0));
        let mut background = Vec::new();
        for i in 0..(BACKGROUND_SLOTS * 3) {
            let (path, gate, running) = (dir.path().to_path_buf(), gate.clone(), running.clone());
            background.push(tokio::spawn(async move {
                let argv = format!("bg-{i}");
                shared_read(
                    &path,
                    &[argv.as_str()],
                    Priority::Background,
                    move || async move {
                        running.fetch_add(1, Ordering::SeqCst);
                        gate.wait_from(0).await;
                        ok(0)
                    },
                )
                .await
            }));
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert_eq!(running.load(Ordering::SeqCst) as usize, BACKGROUND_SLOTS);
        let quick = tokio::time::timeout(
            Duration::from_secs(2),
            shared_read(
                dir.path(),
                &["show", "q"],
                Priority::Interactive,
                || async { ok(5) },
            ),
        )
        .await
        .expect("an interactive read must not wait for background work");
        assert_eq!(quick, ok(5));
        for task in &background {
            task.abort();
        }
    }

    fn flights_in_progress_for(path: &Path) -> usize {
        let workspace = canonical(path);
        FLIGHTS
            .lock()
            .map(|f| f.keys().filter(|k| k.workspace == workspace).count())
            .unwrap_or(0)
    }
}
