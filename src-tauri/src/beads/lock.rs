//! Per-repo singleton write lock.
//!
//! Guards the `.beads/issues.jsonl` write path so two concurrent writers
//! in the same UI session (or two Tauri commands racing on a single
//! repo) cannot interleave their `bd` invocations and corrupt the
//! append-only log. The lock is per-repo, not global, so opening two
//! different repos never blocks.
//!
//! Stored in Tauri's managed state via `app.manage(WriteLock::new())`
//! and acquired from a command with `tauri::State<'_, WriteLock>`.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use tokio::sync::{Mutex, OwnedMutexGuard};
use tokio::time::timeout;

use crate::beads::types::BdError;

/// A guard that releases the per-repo inner mutex on `Drop`, and
/// removes the path's entry once nobody holds or waits for it.
///
/// Holding the guard across `.await` is safe: the inner guard is an
/// `OwnedMutexGuard<()>` that owns the lock until drop (RAII).
pub struct WriteGuard {
    pub repo_path: PathBuf,
    /// The map key (canonical path) this guard holds.
    key: PathBuf,
    locks: Locks,
    inner_guard: Option<OwnedMutexGuard<()>>,
}

impl Drop for WriteGuard {
    fn drop(&mut self) {
        log::debug!("Releasing write lock for {}", self.repo_path.display());
        // Release first, then forget the entry if nobody else holds
        // or waits for it (C05: the table must not grow per path).
        drop(self.inner_guard.take());
        prune(&self.locks, &self.key);
    }
}

type Locks = Arc<std::sync::Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>>;

/// Drop `key`'s entry when the map's reference is the only one left:
/// no owner (its guard holds one) and no waiter (each holds a clone).
fn prune(locks: &Locks, key: &Path) {
    if let Ok(mut map) = locks.lock() {
        if map.get(key).is_some_and(|m| Arc::strong_count(m) == 1) {
            map.remove(key);
        }
    }
}

/// Keyed map of per-repo inner mutexes. The outer map lock is only
/// held to look up or prune an entry, never across an await; the
/// inner `Arc<Mutex<()>>` per path serializes writes to that repo.
pub struct WriteLock {
    locks: Locks,
}

impl WriteLock {
    pub fn new() -> Self {
        Self {
            locks: Arc::new(std::sync::Mutex::new(HashMap::new())),
        }
    }

    /// Paths with an owner or a waiter right now.
    #[cfg(test)]
    pub fn entries(&self) -> usize {
        self.locks.lock().map(|m| m.len()).unwrap_or(0)
    }

    /// Try to acquire the per-repo write lock within `timeout_dur`.
    ///
    /// Returns `BdError::AlreadyLocked { repo_path }` on timeout. On
    /// success, returns a `WriteGuard` that holds the lock until
    /// dropped. The default timeout in `try_write_lock_cmd` is 2s.
    pub async fn try_acquire_write(
        &self,
        repo_path: &Path,
        timeout_dur: Duration,
    ) -> Result<WriteGuard, BdError> {
        // One key per physical workspace: `./repo`, `repo/` and a
        // symlinked path must share a lock. A path that doesn't exist
        // (yet) keeps its spelling. Guard and error keep the caller's
        // spelling (Windows canonical paths carry a `\\?\` prefix).
        let canonical =
            std::fs::canonicalize(repo_path).unwrap_or_else(|_| repo_path.to_path_buf());
        let repo_key = repo_path.to_path_buf();

        let inner = {
            let mut map = self.locks.lock().expect("write lock map poisoned");
            map.entry(canonical.clone())
                .or_insert_with(|| Arc::new(Mutex::new(())))
                .clone()
        };

        match timeout(timeout_dur, inner.lock_owned()).await {
            Ok(guard) => Ok(WriteGuard {
                repo_path: repo_key,
                key: canonical,
                locks: Arc::clone(&self.locks),
                inner_guard: Some(guard),
            }),
            Err(_) => {
                // `inner` (this waiter's reference) is gone after the
                // timeout future; forget the entry if it was the last.
                prune(&self.locks, &canonical);
                Err(BdError::AlreadyLocked {
                    repo_path: repo_key.to_string_lossy().into_owned(),
                })
            }
        }
    }
}

impl Default for WriteLock {
    fn default() -> Self {
        Self::new()
    }
}

/// Default timeout for the per-repo write lock acquired by
/// `runner::run_bd_locked` (2s). Picked to be long enough for a single
/// `bd` write under load but short enough that the UI doesn't sit on a
/// spinner forever.
pub const DEFAULT_WRITE_LOCK_TIMEOUT: Duration = Duration::from_secs(2);

#[cfg(test)]
mod tests {
    use super::*;

    /// RAII helper: acquire a lock, run `f` while holding it, then
    /// release. Lets a test hold a write for a known duration without
    /// juggling guards manually.
    async fn hold_write_for(lock: &WriteLock, path: &Path, dur: Duration) -> WriteGuard {
        let guard = lock
            .try_acquire_write(path, Duration::from_millis(500))
            .await
            .expect("first acquire should succeed");
        tokio::time::sleep(dur).await;
        guard
    }

    #[tokio::test]
    async fn test_concurrent_same_path() {
        // Two concurrent acquire attempts on the same path; the
        // second must fail with `AlreadyLocked` because the first
        // is still holding the inner mutex when the timeout fires.
        let lock = Arc::new(WriteLock::new());
        let path = PathBuf::from("/tmp/repo-same");

        // Hold the lock for 200ms from one task, then race a 50ms
        // timeout from a second task. The second should time out.
        let lock2 = Arc::clone(&lock);
        let path2 = path.clone();
        let holder = tokio::spawn(async move {
            hold_write_for(&lock2, &path2, Duration::from_millis(200)).await;
        });

        // Yield so `holder` gets the inner lock first.
        tokio::time::sleep(Duration::from_millis(20)).await;

        let result = lock
            .try_acquire_write(&path, Duration::from_millis(50))
            .await;

        holder.await.expect("holder task");

        match result {
            Err(BdError::AlreadyLocked { repo_path }) => {
                assert_eq!(repo_path, path.to_string_lossy().into_owned());
            }
            Ok(_) => panic!("expected AlreadyLocked, got Ok"),
            Err(other) => panic!("expected AlreadyLocked, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn test_concurrent_different_paths() {
        // Two concurrent acquires on *different* paths must both
        // succeed — the per-repo mutex map means writes to disjoint
        // repos are independent.
        let lock = WriteLock::new();
        let path_a = PathBuf::from("/tmp/repo-a");
        let path_b = PathBuf::from("/tmp/repo-b");

        let lock_a = Arc::new(lock);
        let lock_b = Arc::clone(&lock_a);
        let path_a_clone = path_a.clone();
        let path_b_clone = path_b.clone();

        let task_a = tokio::spawn(async move {
            lock_a
                .try_acquire_write(&path_a_clone, Duration::from_millis(500))
                .await
        });
        let task_b = tokio::spawn(async move {
            lock_b
                .try_acquire_write(&path_b_clone, Duration::from_millis(500))
                .await
        });

        let (res_a, res_b) = tokio::join!(task_a, task_b);
        let guard_a = res_a.expect("task a").expect("path a ok");
        let guard_b = res_b.expect("task b").expect("path b ok");

        // Both locks held simultaneously — proves the map keys are
        // distinct and the inner mutexes are per-path.
        assert_eq!(guard_a.repo_path, path_a);
        assert_eq!(guard_b.repo_path, path_b);
    }

    #[tokio::test]
    async fn test_spellings_of_one_repo_share_a_lock() {
        let dir = tempfile::tempdir().expect("tempdir");
        let repo = dir.path().join("repo");
        std::fs::create_dir(&repo).expect("mkdir");
        let lock = WriteLock::new();
        let _held = lock
            .try_acquire_write(&repo, Duration::from_millis(50))
            .await
            .expect("first");
        let other_spelling = repo.join(".").join("..").join("repo");
        let second = lock
            .try_acquire_write(&other_spelling, Duration::from_millis(50))
            .await;
        assert!(matches!(second, Err(BdError::AlreadyLocked { .. })));
    }

    #[tokio::test]
    async fn entries_go_away_once_no_owner_or_waiter_is_left() {
        let lock = Arc::new(WriteLock::new());
        let dir = tempfile::tempdir().expect("tempdir");
        let held = lock
            .try_acquire_write(dir.path(), Duration::from_millis(50))
            .await
            .expect("first");
        // A waiter that times out leaves the owner's entry alone.
        let waiter = lock
            .try_acquire_write(dir.path(), Duration::from_millis(20))
            .await;
        assert!(waiter.is_err());
        assert_eq!(lock.entries(), 1);
        // A waiter still queued keeps the entry after the owner leaves.
        let queued = {
            let lock = Arc::clone(&lock);
            let path = dir.path().to_path_buf();
            tokio::spawn(async move {
                lock.try_acquire_write(&path, Duration::from_secs(2))
                    .await
                    .map(drop)
            })
        };
        tokio::time::sleep(Duration::from_millis(20)).await;
        drop(held);
        queued.await.expect("join").expect("queued writer");
        assert_eq!(lock.entries(), 0);
        for i in 0..100 {
            let path = dir.path().join(format!("r{i}"));
            drop(
                lock.try_acquire_write(&path, Duration::from_millis(50))
                    .await,
            );
        }
        assert_eq!(lock.entries(), 0, "the table must not grow");
    }

    #[tokio::test]
    async fn test_lock_released_on_drop() {
        // After dropping the guard, a fresh acquire on the same
        // path must succeed immediately (proves RAII release).
        let lock = WriteLock::new();
        let path = PathBuf::from("/tmp/repo-drop");

        {
            let _guard = lock
                .try_acquire_write(&path, Duration::from_millis(500))
                .await
                .expect("first acquire");
        } // guard dropped here

        // Second acquire should succeed; if the inner mutex leaked,
        // this would block until the 500ms timeout.
        let started = std::time::Instant::now();
        let _guard2 = lock
            .try_acquire_write(&path, Duration::from_millis(500))
            .await
            .expect("second acquire after drop");
        let elapsed = started.elapsed();
        assert!(
            elapsed < Duration::from_millis(100),
            "second acquire took {elapsed:?}, expected <100ms — guard was not released"
        );
    }
}
