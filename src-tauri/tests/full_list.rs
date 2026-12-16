//! Integration test for the complete-list contract (Collier-7f6):
//! with a configured `list.limit`, the list command, the watcher and
//! the graph (all `FULL_LIST_ARGV`) still see every issue, closed
//! ones included, while an explicit limit still caps the result.

use std::path::Path;
use std::process::Command;

use serde_json::Value;
use tauri_app_lib::beads_export_for_tests::{runner, FULL_LIST_ARGV};
use tempfile::TempDir;

mod common;

fn bd(dir: &Path, args: &[&str]) {
    let out = Command::new("bd")
        .args(args)
        .current_dir(dir)
        // Never let a developer's sync remote turn the temp workspace
        // into a clone of a real database.
        .env_remove("BD_SYNC_REMOTE")
        .output()
        .expect("spawn bd");
    assert!(
        out.status.success(),
        "bd {args:?} failed:\n{}\n{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
}

/// A workspace with `count` issues, every third one closed, and a
/// configured `list.limit` of 5.
fn seeded_workspace(count: usize) -> TempDir {
    let tmp = TempDir::new().expect("tempdir");
    let dir = tmp.path();
    let git = Command::new("git")
        .args(["init", "-q"])
        .current_dir(dir)
        .status()
        .expect("git init");
    assert!(git.success());
    bd(dir, &["init", "--quiet", "--prefix", "fl"]);
    let mut jsonl = String::new();
    for i in 0..count {
        let status = if i % 3 == 0 { "closed" } else { "open" };
        let closed_at = if status == "closed" {
            r#","closed_at":"2026-01-02T00:00:00Z""#
        } else {
            ""
        };
        jsonl.push_str(&format!(
            r#"{{"id":"fl-{i:04}","title":"Issue {i}","status":"{status}","priority":2,"issue_type":"task","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z"{closed_at}}}"#
        ));
        jsonl.push('\n');
    }
    let file = dir.join("seed.jsonl");
    std::fs::write(&file, jsonl).expect("write seed");
    bd(dir, &["import", file.to_str().expect("utf-8 path")]);
    bd(dir, &["config", "set", "list.limit", "5"]);
    tmp
}

async fn ids(dir: &Path, argv: &[&str]) -> Vec<String> {
    let out = runner::run_bd(argv, dir).await.expect("bd list");
    let runner::BdOutput::Json { value } = out else {
        panic!("expected JSON");
    };
    let mut ids: Vec<String> = value
        .get("data")
        .and_then(Value::as_array)
        .expect("data array")
        .iter()
        .filter_map(|i| i.get("id").and_then(Value::as_str).map(str::to_owned))
        .collect();
    ids.sort();
    ids
}

#[tokio::test]
async fn full_list_ignores_a_configured_limit_and_explicit_limits_still_cap() {
    if common::skip_if_no_bd() {
        return;
    }
    let tmp = seeded_workspace(120);
    let dir = tmp.path();
    let all = ids(dir, &FULL_LIST_ARGV).await;
    assert_eq!(all.len(), 120, "complete list must hold every issue");
    assert!(
        all.contains(&"fl-0000".to_string()),
        "closed issues included"
    );
    let capped = ids(dir, &["list", "--all", "--limit", "3", "--json"]).await;
    assert!(
        capped.len() <= 3,
        "explicit limit caps: got {}",
        capped.len()
    );
}
