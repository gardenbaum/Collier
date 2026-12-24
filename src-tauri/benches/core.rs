//! Benchmarks of the core without bd and without Tauri (Native-02
//! H1): parsing a full list, folding it into the watcher's snapshot
//! and projecting what the views read from it.
//!
//! ```sh
//! cd src-tauri
//! cargo bench --bench core
//! cargo bench --bench core -- fold   # one group
//! ```
//!
//! The input has no randomness: the same size gives the same issues.
//! What a bd process costs is in `tests/perf_reference.rs`.

use std::sync::Arc;

use divan::Bencher;
use serde_json::{json, Value};
use tauri_app_lib::beads_export_for_tests::watch_batch::{self, Snapshot};
use tauri_app_lib::beads_export_for_tests::{envelope, Issue};

fn main() {
    divan::main();
}

/// Issue counts: the reference size and the wave's target size.
const SIZES: [usize; 2] = [1_200, 10_000];

/// `bd list --all --json` for `count` issues, as bd prints it.
fn list_json(count: usize) -> String {
    let issues: Vec<Value> = (0..count)
        .map(|i| {
            let status = ["open", "in_progress", "blocked", "closed"][i % 4];
            let issue_type = ["task", "bug", "feature", "epic"][i % 4];
            let assignee = ["ada", "bob", "cyd"][i % 3];
            let label = ["ui", "backend", "docs"][i % 3];
            let mut issue = json!({
                "id": format!("bench-{i:05}"),
                "title": format!("Issue {i}: a title of usual length"),
                "description": format!("Description of issue {i}. ").repeat(12),
                "status": status,
                "priority": i % 5,
                "issue_type": issue_type,
                "owner": "ada@example.com",
                "assignee": assignee,
                "created_at": "2026-01-01T08:00:00Z",
                "updated_at": "2026-01-02T08:00:00Z",
                "labels": [label],
                "dependency_count": u32::from(i % 7 == 1),
                "dependent_count": 0,
                "comment_count": i % 3,
            });
            if i % 7 == 1 {
                issue["dependencies"] = json!([{
                    "issue_id": format!("bench-{i:05}"),
                    "depends_on_id": format!("bench-{:05}", i - 1),
                    "type": "blocks",
                }]);
            }
            issue
        })
        .collect();
    json!({ "data": issues }).to_string()
}

fn issues(count: usize) -> Vec<Issue> {
    let value: Value = serde_json::from_str(&list_json(count)).expect("json");
    envelope::extract_issues(value).expect("issues")
}

fn snapshot(count: usize) -> Arc<Snapshot> {
    watch_batch::fold(None, 1, "/bench", issues(count), false).snapshot
}

/// `issues` with the first `changes` titles changed.
fn changed(mut issues: Vec<Issue>, changes: usize) -> Vec<Issue> {
    for issue in issues.iter_mut().take(changes) {
        issue.title.push_str(" (edited)");
    }
    issues
}

/// bd's answer, from text to issues.
#[divan::bench(args = SIZES)]
fn parse_full_list(bencher: Bencher, count: usize) {
    let text = list_json(count);
    bencher.bench_local(|| {
        let value: Value = serde_json::from_str(divan::black_box(&text)).expect("json");
        envelope::extract_issues(value).expect("issues")
    });
}

mod fold {
    use super::*;

    /// The first read of a session: a baseline.
    #[divan::bench(args = SIZES)]
    fn baseline(bencher: Bencher, count: usize) {
        bencher
            .with_inputs(|| issues(count))
            .bench_local_values(|read| watch_batch::fold(None, 1, "/bench", read, false));
    }

    /// A read that changed nothing: no batch.
    #[divan::bench(args = SIZES)]
    fn unchanged(bencher: Bencher, count: usize) {
        let prev = snapshot(count);
        bencher
            .with_inputs(|| issues(count))
            .bench_local_values(|read| watch_batch::fold(Some(&prev), 1, "/bench", read, false));
    }

    /// One issue edited: the usual delta.
    #[divan::bench(args = SIZES)]
    fn one_change(bencher: Bencher, count: usize) {
        let prev = snapshot(count);
        bencher
            .with_inputs(|| changed(issues(count), 1))
            .bench_local_values(|read| watch_batch::fold(Some(&prev), 1, "/bench", read, false));
    }

    /// 500 issues edited at once (an import, a bulk edit).
    #[divan::bench(args = SIZES)]
    fn bulk_change(bencher: Bencher, count: usize) {
        let prev = snapshot(count);
        bencher
            .with_inputs(|| changed(issues(count), 500))
            .bench_local_values(|read| watch_batch::fold(Some(&prev), 1, "/bench", read, false));
    }
}

mod views {
    use super::*;

    /// The unfiltered list from the snapshot, as IPC text.
    #[divan::bench(args = SIZES)]
    fn list_rows(bencher: Bencher, count: usize) {
        let snapshot = snapshot(count);
        bencher.bench_local(|| serde_json::to_string(&snapshot.owned_rows()).expect("json"));
    }

    /// One detail from the snapshot, as IPC text.
    #[divan::bench(args = SIZES)]
    fn detail(bencher: Bencher, count: usize) {
        let snapshot = snapshot(count);
        let id = format!("bench-{:05}", count / 2);
        bencher.bench_local(|| {
            serde_json::to_string(&snapshot.detail(divan::black_box(&id))).expect("json")
        });
    }

    /// A baseline batch for a resync: every row again.
    #[divan::bench(args = SIZES)]
    fn resync_baseline(bencher: Bencher, count: usize) {
        let snapshot = snapshot(count);
        bencher.bench_local(|| {
            serde_json::to_string(&watch_batch::baseline_batch(&snapshot, "/bench")).expect("json")
        });
    }
}
