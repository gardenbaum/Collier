//! Start cache (Tempo-01 package 4).
//!
//! Each confirmed full read of the watcher leaves the workspace's rows
//! on disk (`<app cache>/start-cache/<hash>.json`, at most every 30 s
//! and once more when the watcher stops). When the app opens a
//! workspace again it shows these rows at once, marked as not yet
//! confirmed, while the first real read runs. At 10,000 issues the list
//! then appears from the file instead of after a full bd read (about
//! 1.7 s in an embedded store).
//!
//! Rows from the cache are not what bd says now. Until the first real
//! read of the workspace confirms them, writes to it wait (see
//! [`until_confirmed`], called by the runner's write path), so an edit
//! never starts from rows nobody has checked. The wait ends with the
//! confirming read or after [`CONFIRM_TIMEOUT`].
//!
//! Only the most recent [`MAX_FILES`] workspaces keep a file.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, OnceLock};
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use specta::Type;
use tokio::sync::Notify;

use crate::beads::IssueRow;

/// Files kept; the oldest go first.
pub const MAX_FILES: usize = 12;

/// At most one save per workspace in this span (plus the one on stop).
const SAVE_EVERY: Duration = Duration::from_secs(30);

/// How long a write waits for the read that confirms cached rows.
pub const CONFIRM_TIMEOUT: Duration = Duration::from_secs(8);

/// Bumped when the file layout changes; older files are ignored.
const FORMAT: u32 = 1;

static DIR: OnceLock<PathBuf> = OnceLock::new();

/// Where the files go (`<app cache>/start-cache`); set once at start.
/// Without it nothing is saved or loaded.
pub fn set_dir(dir: PathBuf) {
    let _ = DIR.set(dir);
}

#[derive(Serialize, Deserialize)]
struct CacheFile {
    format: u32,
    path: String,
    saved_at: DateTime<Utc>,
    rows: Vec<IssueRow>,
}

/// The rows of a workspace as the cache holds them.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CachedRows {
    pub rows: Vec<IssueRow>,
    /// When the read behind these rows was confirmed.
    pub saved_at: DateTime<Utc>,
}

/// Workspaces whose cached rows went out and wait for a real read.
static HELD: LazyLock<Mutex<HashMap<String, Arc<Notify>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// Workspaces with a confirmed read in this run: their cache is not
/// offered any more (the watcher or bd answers directly).
static CONFIRMED: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(|| Mutex::new(HashSet::new()));

static LAST_SAVE: LazyLock<Mutex<HashMap<String, Instant>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// The newest save asked for per workspace. A save that is no longer
/// the newest skips its write: the newer one has fresher rows.
static SAVE_SEQ: LazyLock<Mutex<HashMap<String, u64>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// One save at a time: two saves of a workspace share a temporary
/// file, and a rename must never take a half-written one.
static SAVING: Mutex<()> = Mutex::new(());

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// File name of a workspace: FNV-1a of its path, stable across builds
/// (std's hasher is not).
fn file_name(path: &str) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in path.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{hash:016x}.json")
}

/// The cached rows of `path` in `dir`, if a file for exactly this path
/// and format is there.
pub fn load_from(dir: &Path, path: &str) -> Option<CachedRows> {
    let bytes = std::fs::read(dir.join(file_name(path))).ok()?;
    let file: CacheFile = serde_json::from_slice(&bytes)
        .map_err(|e| log::debug!("start cache for {path} unreadable: {e}"))
        .ok()?;
    (file.format == FORMAT && file.path == path).then_some(CachedRows {
        rows: file.rows,
        saved_at: file.saved_at,
    })
}

/// Write the rows of `path` to `dir` (atomically, through a temporary
/// file) and keep only the newest [`MAX_FILES`] files.
pub fn save_to(dir: &Path, path: &str, rows: Vec<IssueRow>) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let file = CacheFile {
        format: FORMAT,
        path: path.to_owned(),
        saved_at: Utc::now(),
        rows,
    };
    let target = dir.join(file_name(path));
    let tmp = target.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec(&file)?)?;
    std::fs::rename(&tmp, &target)?;
    prune(dir, MAX_FILES);
    Ok(())
}

fn prune(dir: &Path, keep: usize) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<(std::time::SystemTime, PathBuf)> = entries
        .filter_map(Result::ok)
        .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
        .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
        .collect();
    files.sort_by_key(|(modified, _)| std::cmp::Reverse(*modified));
    for (_, old) in files.into_iter().skip(keep) {
        let _ = std::fs::remove_file(old);
    }
}

/// A full read of `path` was confirmed: writes waiting for it go on,
/// the cache is no longer offered, and the rows are saved unless the
/// last save is recent. `force` saves anyway (the watcher stops).
pub fn confirmed(path: &str, rows: impl FnOnce() -> Vec<IssueRow> + Send + 'static, force: bool) {
    lock(&CONFIRMED).insert(path.to_owned());
    if let Some(waiting) = lock(&HELD).remove(path) {
        waiting.notify_waiters();
    }
    let Some(dir) = DIR.get() else {
        return;
    };
    {
        let mut last = lock(&LAST_SAVE);
        let now = Instant::now();
        if !force
            && last
                .get(path)
                .is_some_and(|t| now.duration_since(*t) < SAVE_EVERY)
        {
            return;
        }
        last.insert(path.to_owned(), now);
    }
    let dir = dir.clone();
    let path = path.to_owned();
    let seq = next_save(&path);
    tauri::async_runtime::spawn_blocking(move || save_in_turn(&dir, &path, seq, rows));
}

/// Number a new save of `path`.
fn next_save(path: &str) -> u64 {
    let mut seqs = lock(&SAVE_SEQ);
    let seq = seqs.get(path).map_or(1, |s| s + 1);
    seqs.insert(path.to_owned(), seq);
    seq
}

/// Run save `seq` of `path` after any save still writing, unless a
/// newer save was asked for meanwhile.
fn save_in_turn(dir: &Path, path: &str, seq: u64, rows: impl FnOnce() -> Vec<IssueRow>) {
    let _turn = lock(&SAVING);
    if lock(&SAVE_SEQ)
        .get(path)
        .is_some_and(|newest| *newest != seq)
    {
        return;
    }
    if let Err(e) = save_to(dir, path, rows()) {
        log::warn!("start cache for {path} not saved: {e}");
    }
}

/// The cached rows of `path` for a first load, or `None` once a real
/// read of it was confirmed in this run. Handing them out holds the
/// workspace's writes until that read.
pub fn offer(path: &str) -> Option<CachedRows> {
    if lock(&CONFIRMED).contains(path) {
        return None;
    }
    let cached = load_from(DIR.get()?, path)?;
    lock(&HELD)
        .entry(path.to_owned())
        .or_insert_with(|| Arc::new(Notify::new()));
    // The read may have been confirmed while the file was read.
    if lock(&CONFIRMED).contains(path) {
        if let Some(waiting) = lock(&HELD).remove(path) {
            waiting.notify_waiters();
        }
    }
    Some(cached)
}

/// Wait (at most `timeout`) until cached rows of `cwd` that went out
/// are confirmed by a real read. Returns at once when none went out.
pub async fn until_confirmed(cwd: &Path, timeout: Duration) {
    let path = cwd.to_string_lossy();
    let Some(waiting) = lock(&HELD).get(path.as_ref()).cloned() else {
        return;
    };
    let notified = waiting.notified();
    tokio::pin!(notified);
    notified.as_mut().enable();
    if !lock(&HELD).contains_key(path.as_ref()) {
        return;
    }
    if tokio::time::timeout(timeout, notified).await.is_err() {
        log::warn!("writing to {path} without a confirmed read (start cache)");
        lock(&HELD).remove(path.as_ref());
    }
}

/// The cached rows of `cwd`, unconfirmed, for the first load of a
/// workspace (`useBeadList`); `None` when there are none or the
/// workspace already had a real read in this run.
#[tauri::command]
pub async fn bd_cached_rows(cwd: String) -> Option<CachedRows> {
    tauri::async_runtime::spawn_blocking(move || offer(&cwd))
        .await
        .ok()
        .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::beads::Issue;

    fn row(id: &str) -> IssueRow {
        let mut issue = Issue::empty();
        issue.id = id.to_owned();
        issue.title = format!("title {id}");
        issue.row()
    }

    /// Codex on PR 373: two saves of one workspace (a periodic one and
    /// the forced one at stop) never write the same temporary file at
    /// once, and the older one gives way to the newer.
    #[test]
    fn saves_of_one_workspace_run_in_turn_and_the_newest_wins() {
        let dir = std::env::temp_dir().join(format!("collier-cache-turn-{}", std::process::id()));
        let path = "/ws/turns";
        let threads: Vec<_> = (0..8)
            .map(|i| {
                let dir = dir.clone();
                let seq = next_save(path);
                std::thread::spawn(move || {
                    save_in_turn(&dir, path, seq, move || {
                        (0..2_000).map(|n| row(&format!("r{i}-{n}"))).collect()
                    });
                })
            })
            .collect();
        for t in threads {
            t.join().expect("save");
        }
        let cached = load_from(&dir, path).expect("a whole file");
        assert_eq!(cached.rows.len(), 2_000);
        assert!(cached.rows[0].id.starts_with("r7-"), "the newest save wins");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn saved_rows_come_back_for_the_same_path_only() {
        let dir = tempfile::tempdir().expect("dir");
        save_to(dir.path(), "/ws/a", vec![row("a-1"), row("a-2")]).expect("save");
        let back = load_from(dir.path(), "/ws/a").expect("cached");
        assert_eq!(back.rows, vec![row("a-1"), row("a-2")]);
        assert!(load_from(dir.path(), "/ws/b").is_none());
    }

    #[test]
    fn an_unreadable_or_foreign_file_is_ignored() {
        let dir = tempfile::tempdir().expect("dir");
        std::fs::write(dir.path().join(file_name("/ws/a")), b"{not json").expect("write");
        assert!(load_from(dir.path(), "/ws/a").is_none());
        // Same name, other path inside (a hash collision): not ours.
        save_to(dir.path(), "/ws/b", vec![row("b-1")]).expect("save");
        std::fs::rename(
            dir.path().join(file_name("/ws/b")),
            dir.path().join(file_name("/ws/a")),
        )
        .expect("rename");
        assert!(load_from(dir.path(), "/ws/a").is_none());
    }

    #[test]
    fn only_the_newest_files_stay() {
        let dir = tempfile::tempdir().expect("dir");
        for i in 0..MAX_FILES + 3 {
            save_to(dir.path(), &format!("/ws/{i}"), vec![row("x-1")]).expect("save");
            // Distinct modification times on coarse file systems.
            std::thread::sleep(Duration::from_millis(5));
        }
        let left = std::fs::read_dir(dir.path()).expect("dir").count();
        assert_eq!(left, MAX_FILES);
        assert!(load_from(dir.path(), &format!("/ws/{}", MAX_FILES + 2)).is_some());
        assert!(load_from(dir.path(), "/ws/0").is_none());
    }

    #[test]
    fn file_names_are_stable() {
        assert_eq!(file_name("/ws/a"), file_name("/ws/a"));
        assert_ne!(file_name("/ws/a"), file_name("/ws/b"));
        assert_eq!(file_name(""), "cbf29ce484222325.json");
    }

    #[tokio::test]
    async fn writes_wait_for_the_confirming_read() {
        let path = "/tmp/start-cache-test-wait";
        lock(&HELD).insert(path.to_owned(), Arc::new(Notify::new()));
        let waiting = tokio::spawn(until_confirmed(Path::new(path), Duration::from_secs(5)));
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(!waiting.is_finished(), "the write waits");
        let started = Instant::now();
        confirmed(path, Vec::new, false);
        waiting.await.expect("joined");
        assert!(started.elapsed() < Duration::from_secs(1));
        // Confirmed in this run: nothing is offered or held any more.
        assert!(offer(path).is_none());
        until_confirmed(Path::new(path), Duration::from_secs(5)).await;
    }

    /// Save and load the rows of a real workspace (`COLLIER_CACHE_WS`)
    /// and print size and timings. `cargo test --release --lib
    /// start_cache_against_real_bd -- --ignored --nocapture`.
    #[tokio::test]
    #[ignore = "needs a workspace in COLLIER_CACHE_WS"]
    async fn start_cache_against_real_bd() {
        use crate::beads::adapter::{IssueSource, Lane};
        let ws = std::env::var("COLLIER_CACHE_WS").expect("COLLIER_CACHE_WS");
        let started = Instant::now();
        let issues = crate::beads::adapter::Cli
            .all(Path::new(&ws), Lane::Background)
            .await
            .expect("bd list");
        let read_ms = started.elapsed().as_millis();
        let rows: Vec<IssueRow> = issues.into_iter().map(Issue::into_row).collect();
        let dir = tempfile::tempdir().expect("dir");
        let started = Instant::now();
        save_to(dir.path(), &ws, rows.clone()).expect("save");
        let save_ms = started.elapsed().as_millis();
        let bytes = std::fs::metadata(dir.path().join(file_name(&ws)))
            .expect("file")
            .len();
        let mut load_ms = Vec::new();
        for _ in 0..5 {
            let started = Instant::now();
            let back = load_from(dir.path(), &ws).expect("cached");
            load_ms.push(started.elapsed().as_millis());
            assert_eq!(back.rows, rows);
        }
        load_ms.sort_unstable();
        println!(
            "issues={} bd_read_ms={read_ms} save_ms={save_ms} file_kb={} load_ms={load_ms:?}",
            rows.len(),
            bytes / 1024
        );
    }

    #[tokio::test]
    async fn a_write_goes_on_after_the_timeout() {
        let path = "/tmp/start-cache-test-timeout";
        lock(&HELD).insert(path.to_owned(), Arc::new(Notify::new()));
        let started = Instant::now();
        until_confirmed(Path::new(path), Duration::from_millis(50)).await;
        assert!(started.elapsed() >= Duration::from_millis(50));
        assert!(!lock(&HELD).contains_key(path), "no second wait");
    }
}
