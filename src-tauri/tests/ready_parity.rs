//! Ready and blocked from the snapshot against real bd (Tempo-02
//! package 2): for a fixed matrix and for random workspaces,
//! `ready_model` must give exactly what `bd ready --limit 0` (ids and
//! order) and `bd blocked` (ids) report. The bd matrix runs this for
//! the oldest supported, the pinned and the latest bd, so a bd release
//! that changes its rules shows up here before it reaches a user. The
//! app itself checks once per workspace and session as well, and goes
//! back to bd on a mismatch.

use std::collections::BTreeSet;
use std::path::Path;
use std::process::Command;
use std::sync::Arc;

use chrono::Utc;
use serde_json::Value;
use tauri_app_lib::beads_export_for_tests::{envelope, ready_model, runner, Issue, FULL_LIST_ARGV};
use tempfile::TempDir;

mod common;

fn bd_raw(dir: &Path, args: &[&str]) -> std::process::Output {
    Command::new("bd")
        .args(args)
        .current_dir(dir)
        .env_remove("BD_SYNC_REMOTE")
        .env("BD_JSON_ENVELOPE", "1")
        .output()
        .expect("spawn bd")
}

fn bd(dir: &Path, args: &[&str]) -> Value {
    let out = bd_raw(dir, args);
    assert!(
        out.status.success(),
        "bd {args:?} failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    serde_json::from_slice(&out.stdout).unwrap_or(Value::Null)
}

fn data(value: &Value) -> &Value {
    value.get("data").unwrap_or(value)
}

fn ids(value: &Value) -> Vec<String> {
    data(value)
        .as_array()
        .map(|rows| {
            rows.iter()
                .filter_map(|row| row["id"].as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default()
}

fn workspace(prefix: &str) -> TempDir {
    let tmp = TempDir::new().expect("tempdir");
    assert!(Command::new("git")
        .args(["init", "-q"])
        .current_dir(tmp.path())
        .status()
        .expect("git")
        .success());
    bd(tmp.path(), &["init", "--quiet", "--prefix", prefix]);
    tmp
}

fn create(dir: &Path, title: &str, extra: &[&str]) -> String {
    let mut args = vec!["create", title, "--json"];
    args.extend_from_slice(extra);
    data(&bd(dir, &args))["id"].as_str().expect("id").to_owned()
}

async fn snapshot(dir: &Path) -> Vec<Arc<Issue>> {
    match runner::run_bd(&FULL_LIST_ARGV, dir)
        .await
        .expect("full list")
    {
        runner::BdOutput::Json { value } => envelope::extract_issues(value)
            .expect("issues")
            .into_iter()
            .map(Arc::new)
            .collect(),
        runner::BdOutput::Text { value } => panic!("expected JSON, got {value}"),
    }
}

/// One issue and what it depends on, for a failure message.
fn describe(issues: &[Arc<Issue>], id: &str) -> String {
    let Some(issue) = issues.iter().find(|i| i.id == id) else {
        return "missing".into();
    };
    let deps: Vec<String> = issue
        .dependencies
        .iter()
        .map(|d| {
            let target = issues.iter().find(|i| i.id == d.dependency_id);
            format!(
                "{:?}->{} ({})",
                d.dependency_type,
                d.dependency_id,
                target.map_or("missing", |t| t.status.as_str())
            )
        })
        .collect();
    format!(
        "status {} type {:?} prio {:?} defer {:?} deps [{}]",
        issue.status,
        issue.issue_type,
        issue.priority,
        issue.defer_until,
        deps.join(", ")
    )
}

/// Compare the model with bd for the workspace in `dir`.
async fn assert_parity(dir: &Path, label: &str) {
    let issues = snapshot(dir).await;
    assert_eq!(
        ready_model::unsupported(&issues),
        None,
        "{label}: the matrix must stay inside what the model decides"
    );
    let ready_bd = ids(&bd(dir, &["ready", "--limit", "0", "--json"]));
    let ready_model: Vec<String> = ready_model::ready_rows(&issues, Utc::now())
        .into_iter()
        .map(|row| row.id)
        .collect();
    if ready_model != ready_bd {
        let model: BTreeSet<&String> = ready_model.iter().collect();
        let bd_set: BTreeSet<&String> = ready_bd.iter().collect();
        for id in model.symmetric_difference(&bd_set) {
            eprintln!("{label}: {id} differs: {}", describe(&issues, id));
        }
    }
    assert_eq!(ready_model, ready_bd, "{label}: ready differs from bd");

    let blocked_bd: BTreeSet<String> = ids(&bd(dir, &["blocked", "--json"])).into_iter().collect();
    let blocked_model: BTreeSet<String> = ready_model::blocked_ids(&issues).into_iter().collect();
    assert_eq!(
        blocked_model, blocked_bd,
        "{label}: blocked differs from bd"
    );
}

#[tokio::test]
async fn ready_and_blocked_matrix_match_bd() {
    if common::skip_if_no_bd() {
        return;
    }
    let tmp = workspace("rp");
    let dir = tmp.path();
    let p = |n: &'static str| ["--priority", n];

    let blocker = create(dir, "open blocker", &p("1"));
    let waiting = create(dir, "waits on open blocker", &p("0"));
    bd(dir, &["dep", "add", &waiting, &blocker]);

    let done = create(dir, "closed blocker", &[]);
    let freed = create(dir, "waits on closed blocker", &[]);
    bd(dir, &["dep", "add", &freed, &done]);
    bd(dir, &["close", &done]);

    let epic = create(dir, "blocked epic", &["--type", "epic"]);
    bd(dir, &["dep", "add", &epic, &blocker]);
    let child = create(dir, "child of blocked epic", &["--parent", &epic]);
    let _grandchild = create(dir, "grandchild", &["--parent", &child]);

    let related = create(dir, "related only", &[]);
    bd(
        dir,
        &["dep", "add", &related, &blocker, "--type", "related"],
    );

    let wip = create(dir, "in progress", &p("3"));
    bd(dir, &["update", &wip, "--status", "in_progress"]);
    let manual = create(dir, "manually blocked", &[]);
    bd(dir, &["update", &manual, "--status", "blocked"]);
    let frozen = create(dir, "deferred status", &[]);
    bd(dir, &["update", &frozen, "--status", "deferred"]);
    let later = create(dir, "deferred to 2999", &["--type", "epic"]);
    bd(dir, &["update", &later, "--defer", "2999-01-01"]);
    let _kid = create(dir, "child of deferred", &["--parent", &later]);
    let pinned = create(dir, "pinned blocker", &[]);
    bd(dir, &["update", &pinned, "--status", "pinned"]);
    let behind_pin = create(dir, "waits on pinned", &[]);
    bd(dir, &["dep", "add", &behind_pin, &pinned]);

    assert_parity(dir, "matrix").await;

    // Closing the last blocker frees the issue and the epic's subtree.
    bd(dir, &["close", &blocker]);
    assert_parity(dir, "matrix after close").await;
}

/// A small deterministic generator, so a failing seed can be rerun
/// (`READY_PARITY_SEEDS=7,8`).
struct Lcg(u64);

impl Lcg {
    fn next(&mut self, below: u64) -> u64 {
        self.0 = self
            .0
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        (self.0 >> 33) % below
    }
}

#[tokio::test]
async fn ready_and_blocked_random_workspaces_match_bd() {
    if common::skip_if_no_bd() {
        return;
    }
    let seeds: Vec<u64> = std::env::var("READY_PARITY_SEEDS")
        .ok()
        .map(|raw| {
            raw.split(',')
                .filter_map(|s| s.trim().parse().ok())
                .collect()
        })
        .unwrap_or_else(|| vec![1, 2]);
    for seed in seeds {
        let tmp = workspace("rr");
        let dir = tmp.path();
        let mut rng = Lcg(seed);
        let count = 24;
        let mut ids: Vec<String> = Vec::new();
        for n in 0..count {
            let priority = rng.next(5).to_string();
            let kind = if rng.next(4) == 0 { "epic" } else { "task" };
            let mut extra = vec!["--priority", priority.as_str(), "--type", kind];
            // A tree: a parent is always an earlier issue.
            let parent = (n > 0 && rng.next(3) == 0).then(|| ids[rng.next(n) as usize].clone());
            if let Some(parent) = parent.as_deref() {
                extra.extend_from_slice(&["--parent", parent]);
            }
            ids.push(create(dir, &format!("issue {n}"), &extra));
        }
        for _ in 0..(count * 3 / 2) {
            let from = &ids[rng.next(count) as usize];
            let to = &ids[rng.next(count) as usize];
            if from == to {
                continue;
            }
            let kind = if rng.next(5) == 0 {
                "related"
            } else {
                "blocks"
            };
            // bd refuses some edges (cycles); that is part of the input.
            let _ = bd_raw(dir, &["dep", "add", from, to, "--type", kind]);
        }
        for id in &ids {
            let status = match rng.next(10) {
                0 | 1 => "closed",
                2 => "in_progress",
                3 => "blocked",
                4 => "deferred",
                _ => continue,
            };
            let _ = bd_raw(dir, &["update", id, "--status", status, "--force"]);
        }
        assert_parity(dir, &format!("seed {seed}")).await;
    }
}
