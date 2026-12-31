//! File signals: which `.beads/` events mean a re-read, and which a
//! store write the list does not show.

use super::*;

/// What file events say about a workspace, weakest first, so a batch
/// reports its strongest event.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum ChangeSignal {
    /// Nothing bd-related changed.
    None,
    /// A bd command may have changed the issues: re-read them.
    Touched,
    /// The embedded Dolt store committed a write: re-read, and report
    /// it even if the issue list didn't change (a `store` batch).
    StoreWrite,
}

/// What a debounced batch says about the workspace.
pub(super) fn batch_signal(
    batch: &DebouncedEventBatch,
    manifests: &mut ManifestCache,
) -> ChangeSignal {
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
///   like `bd show` included, writes like `bd comments add` not).
///   Only without embedded Dolt (server mode, JSONL): with it, the
///   manifest below reports every write, and a `last-touched` of its
///   own is a read;
/// - any `*.jsonl` in `.beads/` (JSONL-only workspaces, exports);
/// - a changed embedded Dolt manifest (`embeddeddolt/**/manifest`).
///   It names the database root, so its content changes on every
///   commit, i.e. on every bd write, and on nothing else: reads
///   (including the watcher's own `bd list` and every read the views
///   refetch) rewrite it with the same bytes. Comparing content, not
///   timestamps, is what keeps the watcher and the frontend's
///   store-batch refetches from re-triggering it, which is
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
pub(super) fn events_signal(
    events: &[DebouncedEvent],
    manifests: &mut ManifestCache,
) -> ChangeSignal {
    events
        .iter()
        .map(|e| path_signal(&e.path, manifests))
        .fold(ChangeSignal::None, Ord::max)
}

pub(super) fn path_signal(path: &Path, manifests: &mut ManifestCache) -> ChangeSignal {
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
    if name == "last-touched" && is_embedded_store(path) {
        // Work-01: in an embedded workspace every bd write commits, so
        // the manifest above reports it. `last-touched` alone is a read
        // (`bd show` writes the id it showed): counting it would mark
        // the snapshot stale after every detail bd answered, and the
        // next detail would ask bd again (~1.5 s at 10,000 issues).
        ChangeSignal::None
    } else if name == "last-touched" || name.ends_with(".jsonl") {
        ChangeSignal::Touched
    } else {
        ChangeSignal::None
    }
}

/// `true` when the `.beads/` directory holding `path` stores its data
/// in embedded Dolt (`.beads/embeddeddolt/`).
fn is_embedded_store(path: &Path) -> bool {
    path.parent()
        .is_some_and(|beads| beads.join("embeddeddolt").is_dir())
}

/// Compare the manifest at `path` with its last seen content. A
/// manifest seen for the first time (after attach) is only
/// [`ChangeSignal::Touched`]: the re-read still catches a write to
/// the issue list, and the watcher's own baseline read rewrites the
/// manifest right after attach, which must not count as a write.
pub(super) fn dolt_manifest_signal(path: &Path, manifests: &mut ManifestCache) -> ChangeSignal {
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

/// The manifests under `watch_dir` (a workspace's `.beads/`) as they
/// are now, before the watcher's first read (Tempo-02 package 1). That
/// read rewrites each manifest with the same bytes; seen for the first
/// time, the rewrite would count as a change and start a second full
/// read at every start. A write that lands after this still changes
/// the content and is reported as a store write.
pub(super) fn prime_manifests(watch_dir: &Path) -> ManifestCache {
    let mut manifests = ManifestCache::new();
    let mut stack = vec![watch_dir.join("embeddeddolt")];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                stack.push(path);
            } else if kind.is_file() && entry.file_name() == "manifest" {
                if let Ok(content) = std::fs::read(&path) {
                    manifests.insert(path, content);
                }
            }
        }
    }
    manifests
}
