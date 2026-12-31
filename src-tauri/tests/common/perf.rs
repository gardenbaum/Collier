//! Measuring helpers shared by `perf_reference.rs` and `endurance.rs`
//! (included with `#[path]`, so each test crate compiles its own copy).
#![allow(dead_code)]

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Instant;

use serde_json::{json, Value};
use tauri_app_lib::beads_export_for_tests::{envelope, runner, Issue, FULL_LIST_ARGV};

pub fn env_usize(name: &str, default: usize) -> usize {
    std::env::var(name)
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(default)
}

pub fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("repo root")
        .to_path_buf()
}

pub fn run(dir: &Path, program: &str, args: &[&str]) -> String {
    let out = Command::new(program)
        .args(args)
        .current_dir(dir)
        .env_remove("BD_SYNC_REMOTE")
        .output()
        .unwrap_or_else(|e| panic!("spawn {program}: {e}"));
    assert!(
        out.status.success(),
        "{program} {args:?} failed:\n{}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

/// Size of the workspace's `.beads` directory in MB (bd's Dolt store
/// lives there). Read time grows with the store, not with the issue
/// count alone: Dolt keeps every written chunk until a GC (Collier-qtc).
pub fn store_mb(dir: &Path) -> f64 {
    fn walk(path: &Path) -> u64 {
        let Ok(entries) = std::fs::read_dir(path) else {
            return 0;
        };
        entries
            .flatten()
            .map(|e| match e.file_type() {
                Ok(t) if t.is_dir() => walk(&e.path()),
                Ok(_) => e.metadata().map_or(0, |m| m.len()),
                Err(_) => 0,
            })
            .sum()
    }
    walk(&dir.join(".beads")) as f64 / 1_048_576.0
}

/// Median of the first and of the last `window` values, to tell a
/// constant offset from growth over a long run.
pub fn trend(values: &[f64], window: usize) -> Value {
    let median = |slice: &[f64]| {
        let mut sorted = slice.to_vec();
        sorted.sort_by(f64::total_cmp);
        percentile(&sorted, 50)
    };
    let w = window.min(values.len());
    json!({
        "window": w,
        "first_p50_ms": median(&values[..w]),
        "last_p50_ms": median(&values[values.len() - w..]),
    })
}

/// Nearest-rank percentile, as the app's diagnostics compute it.
pub fn percentile(sorted: &[f64], pct: usize) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    let rank = (sorted.len() * pct).div_ceil(100).max(1);
    sorted[rank.min(sorted.len()) - 1]
}

pub fn summary(mut ms: Vec<f64>) -> Value {
    ms.sort_by(f64::total_cmp);
    json!({
        "n": ms.len(),
        "p50_ms": percentile(&ms, 50),
        "p95_ms": percentile(&ms, 95),
        "max_ms": ms.last().copied().unwrap_or(0.0),
    })
}

pub fn ms_since(t: Instant) -> f64 {
    t.elapsed().as_secs_f64() * 1000.0
}

/// One full read the way the watcher does it (`bd list` + the
/// production `extract_issues`). Returns the issues, the answer's size
/// in bytes and the read's duration; the byte count is taken outside
/// the timed spans.
pub async fn read(dir: &Path) -> (Vec<Issue>, usize, f64) {
    let started = Instant::now();
    let out = runner::run_bd(&FULL_LIST_ARGV, dir).await.expect("bd list");
    let run_ms = ms_since(started);
    let runner::BdOutput::Json { value } = out else {
        panic!("expected JSON");
    };
    let bytes = value.to_string().len();
    let started = Instant::now();
    let issues = envelope::extract_issues(value).expect("issues");
    (issues, bytes, run_ms + ms_since(started))
}
