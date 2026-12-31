//! Endurance run and perf budget (Collier-Native-01 F04).
//!
//! Cycles through three phases on fresh temporary workspaces, with the
//! production runner and the production diff:
//!
//! - load: an external `bd update` of `COLLIER_ENDURANCE_BURST` issues,
//!   then the read + diff that picks it up (the batch must hold exactly
//!   those issues);
//! - rest: an idle pause, then a read that must diff empty;
//! - switch: a read of the second workspace and back, as a workspace
//!   change does.
//!
//! After every cycle it samples the test process's resident memory and
//! counts its child processes (no bd process may outlive its read).
//!
//! Without `COLLIER_ENDURANCE_MINUTES` it is a short structural run
//! (three cycles, 1,000 issues, the fixture script's minimum, about
//! 20 s) that every PR runs in the E2E sync job, next to the GUI suite. The
//! long run (`endurance.yml`, 60 minutes, 10,000 issues, burst 500)
//! writes p50, p95, sample sizes, the memory series and the process
//! counts to `COLLIER_ENDURANCE_OUT`. With `COLLIER_ENDURANCE_BASELINE`
//! pointing at a `perf_reference` report of the same issue count, a
//! warm read median more than 10 % slower is flagged for remeasuring.
//! At the end it cleans the store up (`bd gc --skip-decay`, what the
//! app's «Clean up store» runs) and reads again: when the reads return
//! to their first speed, the slowdown came from the grown store
//! (Collier-3jg.24).
//! App and WebView memory need the desktop app; the report marks them
//! as open.

use std::path::Path;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri_app_lib::beads_export_for_tests::{diff_snapshot, WatcherSnapshot};
use tempfile::TempDir;

mod common;
#[path = "common/perf.rs"]
mod perf;
use perf::{env_usize, ms_since, read, repo_root, run, store_mb, summary, trend};

/// Resident memory of this process in kB (Linux), `None` elsewhere.
fn rss_kb() -> Option<u64> {
    let status = std::fs::read_to_string("/proc/self/status").ok()?;
    status
        .lines()
        .find_map(|l| l.strip_prefix("VmRSS:"))
        .and_then(|v| v.split_whitespace().next())
        .and_then(|v| v.parse().ok())
}

/// Live child processes of this process (Linux), `None` elsewhere.
fn child_processes() -> Option<usize> {
    let me = std::process::id().to_string();
    let entries = std::fs::read_dir("/proc").ok()?;
    Some(
        entries
            .flatten()
            .filter_map(|e| std::fs::read_to_string(e.path().join("stat")).ok())
            .filter(|stat| {
                // pid (comm) state ppid …; comm may hold spaces.
                stat.rsplit_once(')')
                    .and_then(|(_, rest)| rest.split_whitespace().nth(1))
                    == Some(me.as_str())
            })
            .count(),
    )
}

fn seed(dir: &Path, count: usize) {
    run(
        &repo_root(),
        "bash",
        &[
            "scripts/make-large-fixture.sh",
            dir.to_str().expect("utf-8"),
            &count.to_string(),
        ],
    );
}

/// `n` full reads of `dir`, each of which must return `rows` issues.
async fn repeated_reads(dir: &Path, n: usize, rows: usize) -> Value {
    let mut times = Vec::with_capacity(n);
    for _ in 0..n {
        let (issues, _, read_ms) = read(dir).await;
        assert_eq!(issues.len(), rows, "the whole list is read");
        times.push(read_ms);
    }
    summary(times)
}

#[tokio::test]
#[ignore = "seeds 1,000 issues; runs in the E2E sync job and endurance.yml"]
async fn endurance_cycles_keep_batches_exact_and_leave_no_processes() {
    if common::skip_if_no_bd() {
        return;
    }
    let minutes: f64 = std::env::var("COLLIER_ENDURANCE_MINUTES")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(0.0);
    let long = minutes > 0.0;
    let count = env_usize(
        "COLLIER_ENDURANCE_ISSUES",
        if long { 10_000 } else { 1_000 },
    );
    let burst = env_usize("COLLIER_ENDURANCE_BURST", if long { 500 } else { 20 }).min(count);
    let rest = Duration::from_secs(if long { 20 } else { 0 });

    let tmp = TempDir::new().expect("tempdir");
    let a = tmp.path().join("a");
    let b = tmp.path().join("b");
    seed(&a, count);
    run(
        &repo_root(),
        "bash",
        &["scripts/make-second-fixture.sh", b.to_str().expect("utf-8")],
    );

    let (mut current, _, _) = read(&a).await;
    let baseline = WatcherSnapshot::new();
    diff_snapshot(&baseline, &current);

    let run_started = Instant::now();
    let deadline = run_started + Duration::from_secs_f64(minutes * 60.0);
    let (mut load, mut idle, mut switch) = (Vec::new(), Vec::new(), Vec::new());
    let mut samples = Vec::new();
    let mut cycle = 0usize;
    while cycle < 3 || (long && Instant::now() < deadline) {
        cycle += 1;
        // Load: an external burst, then read + diff.
        let export = tmp.path().join("export.jsonl");
        run(&a, "bd", &["export", "-o", export.to_str().expect("utf-8")]);
        let lines: Vec<String> = std::fs::read_to_string(&export)
            .expect("export")
            .lines()
            .enumerate()
            .map(|(i, line)| {
                let mut v: Value = serde_json::from_str(line).expect("jsonl");
                if i < burst {
                    v["title"] = json!(format!("endurance c{cycle} #{i}"));
                    // bd import only takes a row with a newer updated_at:
                    // one second later per cycle, for up to a day of cycles.
                    let (h, m, sec) = (cycle / 3600, cycle / 60 % 60, cycle % 60);
                    v["updated_at"] = json!(format!("2099-01-01T{h:02}:{m:02}:{sec:02}Z"));
                }
                v.to_string()
            })
            .collect();
        let import = tmp.path().join("import.jsonl");
        std::fs::write(&import, lines.join("\n") + "\n").expect("write import");
        run(&a, "bd", &["import", import.to_str().expect("utf-8")]);
        let (next, _, read_ms) = read(&a).await;
        let started = Instant::now();
        let changes = diff_snapshot(&baseline, &next).len();
        load.push(read_ms + ms_since(started));
        assert_eq!(changes, burst, "cycle {cycle}: the batch holds the burst");
        current = next;

        // Rest: idle, then nothing may change.
        tokio::time::sleep(rest).await;
        let (same, _, read_ms) = read(&a).await;
        let started = Instant::now();
        let quiet = diff_snapshot(&baseline, &same).len();
        let idle_ms = read_ms + ms_since(started);
        idle.push(idle_ms);
        assert_eq!(quiet, 0, "cycle {cycle}: an idle read diffs empty");

        // Switch: the other workspace and back.
        let started = Instant::now();
        let (other, _, _) = read(&b).await;
        let (back, _, _) = read(&a).await;
        switch.push(ms_since(started));
        assert!(!other.is_empty());
        assert_eq!(back.len(), current.len(), "cycle {cycle}: A reads whole");

        let children = child_processes();
        samples.push(json!({
            "cycle": cycle,
            "elapsed_s": run_started.elapsed().as_secs(),
            "rss_kb": rss_kb(),
            "idle_read_ms": idle_ms,
            "store_mb": store_mb(&a),
            "child_processes": children,
        }));
        assert!(
            children.is_none_or(|n| n == 0),
            "cycle {cycle}: {children:?} bd processes outlived their reads"
        );
    }

    let rss: Vec<u64> = samples
        .iter()
        .filter_map(|s| s["rss_kb"].as_u64())
        .collect();
    if let (Some(first), Some(last)) = (rss.first(), rss.last()) {
        // Generous bound: the diff keeps one snapshot, nothing grows per cycle.
        assert!(
            *last <= first * 2 + 100_000,
            "resident memory grew from {first} kB to {last} kB"
        );
    }

    // The store is the only thing `bd gc` changes: same rows, same
    // process, so the difference is what the grown store costs.
    let reads = if long { 20 } else { 3 };
    let grown = repeated_reads(&a, reads, current.len()).await;
    let grown_mb = store_mb(&a);
    run(&a, "bd", &["gc", "--skip-decay", "--json"]);
    let cleaned = repeated_reads(&a, reads, current.len()).await;
    let cleaned_mb = store_mb(&a);
    assert!(
        cleaned_mb < grown_mb,
        "bd gc left {cleaned_mb} MB of {grown_mb} MB"
    );

    let load_summary = summary(load);
    let baseline_report = std::env::var("COLLIER_ENDURANCE_BASELINE")
        .ok()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str::<Value>(&s).ok());
    let baseline_p50 = baseline_report
        .as_ref()
        .and_then(|v| v["warm"]["read"]["p50_ms"].as_f64());
    let idle_trend = trend(&idle, 20);
    let store_first_mb = samples.first().and_then(|s| s["store_mb"].as_f64());
    let store_last_mb = samples.last().and_then(|s| s["store_mb"].as_f64());
    let idle_summary = summary(idle);
    let regression = baseline_p50.map(|base| {
        let now = idle_summary["p50_ms"].as_f64().unwrap_or(0.0);
        json!({
            "baseline_warm_read_p50_ms": base,
            "idle_read_p50_ms": now,
            "slower_by_pct": (now / base - 1.0) * 100.0,
            "remeasure": now > base * 1.1,
            // Read time follows the Dolt store, which grows with every
            // write until a GC (Collier-qtc): compare the stores too.
            "baseline_store_mb": baseline_report
                .as_ref()
                .and_then(|v| v["warm"]["store_mb"].as_f64()),
            "store_last_mb": store_last_mb,
        })
    });
    let report = json!({
        "commit": run(&repo_root(), "git", &["rev-parse", "HEAD"]),
        "platform": { "os": std::env::consts::OS, "arch": std::env::consts::ARCH },
        "bd": run(&a, "bd", &["--version"]),
        "mode": if long { "long" } else { "short" },
        "minutes": minutes,
        "issues": count,
        "burst": burst,
        "cycles": cycle,
        "load_read_and_diff": load_summary,
        "idle_read_and_diff": idle_summary,
        "switch_a_b_a": summary(switch),
        "idle_trend": idle_trend,
        "store_mb": { "first": store_first_mb, "last": store_last_mb },
        "clean_up": {
            "before": { "store_mb": grown_mb, "read": grown },
            "after": { "store_mb": cleaned_mb, "read": cleaned },
        },
        "samples": samples,
        "regression": regression,
        "desktop": { "app_rss": "open", "webview_rss": "open" },
    });
    let out = std::env::var("COLLIER_ENDURANCE_OUT").map_or_else(
        |_| std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/endurance.json"),
        std::path::PathBuf::from,
    );
    std::fs::write(&out, serde_json::to_string_pretty(&report).expect("json"))
        .expect("write report");
    println!("{}", serde_json::to_string_pretty(&report).expect("json"));
}
