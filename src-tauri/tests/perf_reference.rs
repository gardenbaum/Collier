//! Reference run for large, active workspaces (Native-01 A01,
//! Collier-67a). Not part of the normal suite (`#[ignore]`): run it
//! on purpose, in release mode, before and after a change:
//!
//! ```sh
//! cd src-tauri
//! COLLIER_PERF_ISSUES=10000 cargo test --release --test perf_reference -- --ignored --nocapture
//! ```
//!
//! It seeds a fresh workspace with `scripts/make-large-fixture.sh`
//! (deterministic content: same count, same issues; its payload hash
//! is part of the report), then measures with the production runner
//! and the production diff:
//!
//! - one cold `bd list` (the first read of the new workspace) and
//!   `COLLIER_PERF_RUNS` (default 30) warm reads, median and p95;
//! - the watcher's diff for 0, 1 and 500 changed issues, in memory;
//! - a real external write of 1 and 500 issues (`bd update`,
//!   `bd import`) followed by the read + diff that picks it up;
//! - what the views cost with and without the watcher's snapshot
//!   (Native-02): the unfiltered list, a detail and the blocked set,
//!   each answered by bd and from the snapshot.
//!
//! `COLLIER_PERF_FIXTURE=<dir>` seeds into `<dir>` once and reuses it
//! on later runs (the run itself works on a copy). `read_paths`
//! compares the ways of asking bd after one change: the full list,
//! `--brief`, `--updated-after`, `bd query` and `bd count`.
//!
//! The JSON report (`COLLIER_PERF_OUT`, default
//! `target/perf-reference.json`) records commit, platform, bd
//! version, storage, issue count and every number. The visible
//! update on screen needs the desktop app; the report marks it as
//! open (`visible: null`) unless `COLLIER_PERF_VISIBLE_MS` brings a
//! value from an E2E run. Only the temporary workspace is written.

use std::path::PathBuf;
use std::time::Instant;

use serde_json::{json, Value};
use tauri_app_lib::beads_export_for_tests::ready_blocked::{blocked_among, blocked_via_bd};
use tauri_app_lib::beads_export_for_tests::{
    diff_snapshot, envelope, runner, show_via_bd, watch_batch, Issue, WatcherSnapshot,
    FULL_LIST_ARGV,
};
use tempfile::TempDir;

mod common;
#[path = "common/perf.rs"]
mod perf;
use perf::{env_usize, ms_since, read, repo_root, run, store_mb, summary};

/// `issues` with the first `n` titles changed, deterministically.
fn mutated(issues: &[Issue], n: usize, round: usize) -> Vec<Issue> {
    let mut next = issues.to_vec();
    for issue in next.iter_mut().take(n) {
        issue.title = format!("{} · r{round}", issue.title);
    }
    next
}

fn diff_cost(issues: &[Issue], changes: usize, runs: usize) -> Value {
    let mut times = Vec::with_capacity(runs);
    let mut sizes = Vec::new();
    for round in 0..runs {
        let baseline = WatcherSnapshot::new();
        diff_snapshot(&baseline, issues);
        let next = mutated(issues, changes, round);
        let started = Instant::now();
        let batch = diff_snapshot(&baseline, &next);
        times.push(ms_since(started));
        sizes.push(batch.len());
    }
    assert!(
        sizes.iter().all(|s| *s == changes),
        "diff found {sizes:?}, expected {changes}"
    );
    let mut value = summary(times);
    value["changes"] = json!(changes);
    value
}

/// Tempo-01 (Collier-4fh.1): what each way of asking bd costs after
/// one external change, so the incremental read is decided on
/// numbers. Every variant runs `runs` times through the production
/// runner; `rows` is what the last answer held.
/// `changed`: the one issue written after `since`. Both incremental
/// variants must return exactly it, or their timings measure nothing.
async fn read_paths(dir: &std::path::Path, since: &str, changed: &str, runs: usize) -> Value {
    let query = format!("updated>{since}");
    let variants: [(&str, Vec<&str>); 5] = [
        ("full", FULL_LIST_ARGV.to_vec()),
        (
            "brief",
            vec!["list", "--all", "--limit", "0", "--brief", "--json"],
        ),
        (
            "updated_after",
            vec![
                "list",
                "--all",
                "--limit",
                "0",
                "--updated-after",
                since,
                "--json",
            ],
        ),
        (
            "query_updated",
            vec!["query", &query, "--all", "--limit", "0", "--json"],
        ),
        ("count", vec!["count", "--json"]),
    ];
    let mut out = serde_json::Map::new();
    for (name, argv) in variants {
        let mut times = Vec::with_capacity(runs);
        let mut bytes = 0;
        let mut rows = Value::Null;
        for _ in 0..runs {
            let started = Instant::now();
            let answer = runner::run_bd(&argv, dir)
                .await
                .unwrap_or_else(|e| panic!("bd {argv:?}: {e:?}"));
            times.push(ms_since(started));
            if let runner::BdOutput::Json { value } = answer {
                bytes = value.to_string().len();
                let issues = envelope::extract_issues(value.clone());
                if matches!(name, "updated_after" | "query_updated") {
                    let ids: Vec<String> = issues
                        .as_ref()
                        .map(|issues| issues.iter().map(|issue| issue.id.clone()).collect())
                        .unwrap_or_default();
                    assert_eq!(
                        ids,
                        vec![changed.to_owned()],
                        "bd {argv:?} finds the changed issue"
                    );
                }
                rows = issues.map_or(Value::Null, |issues| json!(issues.len()));
            }
        }
        out.insert(
            name.to_owned(),
            json!({ "argv": argv, "bytes": bytes, "rows": rows, "read": summary(times) }),
        );
    }
    Value::Object(out)
}

#[tokio::test]
#[ignore = "reference run; see the module docs"]
async fn reference_run() {
    if common::skip_if_no_bd() {
        return;
    }
    let count = env_usize("COLLIER_PERF_ISSUES", 1200);
    let runs = env_usize("COLLIER_PERF_RUNS", 30).max(1);
    let tmp = TempDir::new().expect("tempdir");
    let dir = tmp.path().join("ws");
    let seed_started = Instant::now();
    // Tempo-01 (Collier-4fh.1): `COLLIER_PERF_FIXTURE` keeps a seeded
    // workspace between runs (the workflow caches it), because seeding
    // 10,000 issues takes most of an hour. The run works on a copy, so
    // the kept seed never sees the writes below.
    let kept = std::env::var("COLLIER_PERF_FIXTURE")
        .ok()
        .map(PathBuf::from);
    let seed_into = kept.clone().unwrap_or_else(|| dir.clone());
    let reused = seed_into.join(".fixture-ids.json").is_file();
    if !reused {
        run(
            &repo_root(),
            "bash",
            &[
                "scripts/make-large-fixture.sh",
                seed_into.to_str().expect("utf-8"),
                &count.to_string(),
            ],
        );
    }
    if let Some(kept) = &kept {
        run(
            &repo_root(),
            "cp",
            &[
                "-a",
                kept.to_str().expect("utf-8"),
                dir.to_str().expect("utf-8"),
            ],
        );
    }
    let seed_ms = ms_since(seed_started);
    let ids: Value = serde_json::from_str(
        &std::fs::read_to_string(dir.join(".fixture-ids.json")).expect("fixture ids"),
    )
    .expect("fixture ids json");

    let (issues, bytes, cold_ms) = read(&dir).await;
    // E04: what the UI receives per list read (rows without texts).
    let issue_bytes = serde_json::to_string(&issues).expect("json").len();
    let row_bytes = serde_json::to_string(&issues.iter().map(Issue::row).collect::<Vec<_>>())
        .expect("json")
        .len();
    assert_eq!(
        issues.len(),
        count,
        "full list must hold every seeded issue"
    );

    let mut warm = Vec::with_capacity(runs);
    for _ in 0..runs {
        let (again, _, ms) = read(&dir).await;
        warm.push(ms);
        assert_eq!(again.len(), count);
    }
    // The store the warm reads ran against (endurance compares it).
    let warm_store_mb = store_mb(&dir);

    let diffs: Vec<Value> = [0, 1, 500.min(count)]
        .into_iter()
        .map(|n| diff_cost(&issues, n, runs))
        .collect();

    // Native-02: the same answers from the watcher's snapshot. The
    // list without a snapshot is the warm read above.
    let cwd = dir.to_string_lossy().into_owned();
    let snapshot = watch_batch::fold(None, 1, &cwd, issues.clone(), false).snapshot;
    let few = runs.min(10);
    let mut list_snapshot = Vec::with_capacity(runs);
    let mut detail_snapshot = Vec::with_capacity(runs);
    for round in 0..runs {
        let started = Instant::now();
        let sent = serde_json::to_string(&snapshot.owned_rows()).expect("json");
        list_snapshot.push(ms_since(started));
        assert_eq!(sent.len(), row_bytes);
        let id = &issues[round % count].id;
        let started = Instant::now();
        let sent = serde_json::to_string(&snapshot.detail(id)).expect("json");
        detail_snapshot.push(ms_since(started));
        assert!(sent.len() > 2, "the snapshot holds {id}");
    }
    let mut detail_bd = Vec::with_capacity(few);
    let mut blocked_bd = Vec::with_capacity(few);
    let mut blocked_snapshot = Vec::with_capacity(few);
    for round in 0..few {
        let started = Instant::now();
        show_via_bd(&cwd, &issues[round % count].id)
            .await
            .expect("bd show");
        detail_bd.push(ms_since(started));
        let started = Instant::now();
        let via_bd = blocked_via_bd(cwd.clone()).await.expect("blocked via bd");
        blocked_bd.push(ms_since(started));
        let started = Instant::now();
        let rows = snapshot.rows().iter().map(|issue| &**issue);
        let among = blocked_among(rows, &dir).await.expect("blocked among");
        blocked_snapshot.push(ms_since(started));
        assert_eq!(among.len(), via_bd.len(), "both ways find the same set");
    }

    // Real external writes picked up by a read + diff.
    let baseline = WatcherSnapshot::new();
    diff_snapshot(&baseline, &issues);
    let first = issues[0].id.clone();
    // Tempo-01 (Collier-4fh.1): the moment before the write, so an
    // incremental read after it finds exactly the changed issue.
    let since = run(&dir, "date", &["-u", "+%Y-%m-%dT%H:%M:%SZ"]);
    std::thread::sleep(std::time::Duration::from_millis(1100));
    run(
        &dir,
        "bd",
        &["update", &first, "--title", "perf one change"],
    );
    let (after_one, _, read_ms) = read(&dir).await;
    let started = Instant::now();
    let one_batch = diff_snapshot(&baseline, &after_one).len();
    let one_ms = read_ms + ms_since(started);
    let read_paths = read_paths(&dir, &since, &first, few).await;

    let export = dir.join("perf-export.jsonl");
    run(
        &dir,
        "bd",
        &["export", "-o", export.to_str().expect("utf-8")],
    );
    let lines: Vec<String> = std::fs::read_to_string(&export)
        .expect("export")
        .lines()
        .map(str::to_owned)
        .collect();
    let bulk = 500.min(count);
    let changed: Vec<String> = lines
        .iter()
        .enumerate()
        .map(|(i, line)| {
            let mut v: Value = serde_json::from_str(line).expect("jsonl");
            if i < bulk {
                v["title"] = json!(format!("{} · bulk", v["title"].as_str().unwrap_or("")));
                v["updated_at"] = json!("2099-01-01T00:00:00Z");
            }
            v.to_string()
        })
        .collect();
    let import = dir.join("perf-import.jsonl");
    std::fs::write(&import, changed.join("\n") + "\n").expect("write import");
    run(&dir, "bd", &["import", import.to_str().expect("utf-8")]);
    let (after_bulk, _, read_ms) = read(&dir).await;
    let started = Instant::now();
    let bulk_batch = diff_snapshot(&baseline, &after_bulk).len();
    let bulk_ms = read_ms + ms_since(started);

    // Tempo-02 package 0 (Collier-lj0.1): the binding targets for what
    // Collier itself adds (docs/developer/performance-targets.md). bd's
    // own read time is reported, not gated: it is the runner's and bd's.
    let views_now = json!({
        "list": summary(list_snapshot.clone()),
        "detail": summary(detail_snapshot.clone()),
    });
    let targets = targets_for(count, &views_now);

    let visible = std::env::var("COLLIER_PERF_VISIBLE_MS")
        .ok()
        .and_then(|v| v.parse::<f64>().ok());
    let report = json!({
        "commit": run(&repo_root(), "git", &["rev-parse", "HEAD"]),
        "platform": { "os": std::env::consts::OS, "arch": std::env::consts::ARCH },
        "bd": run(&dir, "bd", &["--version"]),
        "storage": "embedded",
        "issues": count,
        "fixture_payload_sha256": ids.get("payload_sha256").cloned().unwrap_or(Value::Null),
        "seed_ms": seed_ms,
        "seed_reused": reused,
        "list_bytes": bytes,
        "ipc_bytes": { "issues": issue_bytes, "rows": row_bytes },
        "cold": { "read_ms": cold_ms },
        "warm": { "read": summary(warm.clone()), "store_mb": warm_store_mb },
        "diff": diffs,
        "views": {
            "list": { "bd": summary(warm.clone()), "snapshot": summary(list_snapshot) },
            "detail": { "bd": summary(detail_bd), "snapshot": summary(detail_snapshot) },
            "blocked": { "bd": summary(blocked_bd), "snapshot": summary(blocked_snapshot) },
        },
        "read_paths": read_paths,
        "external": {
            "one": { "batch": one_batch, "read_and_diff_ms": one_ms },
            "bulk": { "changes": bulk, "batch": bulk_batch, "read_and_diff_ms": bulk_ms },
        },
        "visible": visible,
        "desktop_run": if visible.is_some() { "measured" } else { "open" },
        "targets": targets,
    });
    assert!(
        one_batch >= 1,
        "one external change must show up in the diff"
    );
    assert!(
        bulk_batch >= bulk,
        "bulk change must show up: {bulk_batch} < {bulk}"
    );
    let out = std::env::var("COLLIER_PERF_OUT").map_or_else(
        |_| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/perf-reference.json"),
        PathBuf::from,
    );
    std::fs::write(&out, serde_json::to_string_pretty(&report).expect("json"))
        .expect("write report");
    println!("{}", serde_json::to_string_pretty(&report).expect("json"));
    println!("report written to {}", out.display());
    let missed: Vec<&Value> = report["targets"]
        .as_array()
        .map(|all| {
            all.iter()
                .filter(|t| t["gate"] == true && t["met"] == false)
                .collect()
        })
        .unwrap_or_default();
    assert!(
        missed.is_empty(),
        "binding performance targets missed: {missed:?}"
    );
}

/// The view-switch target (< 50 ms) for the snapshot answers at
/// `count` issues. Up to 10,000 issues (the binding size) a miss fails
/// the run; above it the numbers are a measuring point only.
fn targets_for(count: usize, views: &Value) -> Value {
    let gate = count <= 10_000;
    let check = |name: &str, target_ms: f64, value: &Value| {
        let p50 = value["p50_ms"].as_f64().unwrap_or(f64::INFINITY);
        json!({
            "name": name,
            "target_ms": target_ms,
            "p50_ms": p50,
            "met": p50 < target_ms,
            "gate": gate,
        })
    };
    json!([
        check("view switch: list from the snapshot", 50.0, &views["list"]),
        check(
            "view switch: detail from the snapshot",
            50.0,
            &views["detail"]
        ),
    ])
}
