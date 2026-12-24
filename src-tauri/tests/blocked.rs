//! `bd_blocked` against real bd (Collier-9zi): the blocked set is
//! the manual `blocked` status plus what `bd blocked` reports, never
//! a closed blocker, a parent-child or a related link.

use std::path::Path;
use std::process::Command;

use serde_json::Value;
use tauri_app_lib::beads_export_for_tests::ready_blocked::{blocked_among, blocked_via_bd};
use tauri_app_lib::beads_export_for_tests::{envelope, runner, FULL_LIST_ARGV};
use tempfile::TempDir;

mod common;

fn bd(dir: &Path, args: &[&str]) -> Value {
    let out = Command::new("bd")
        .args(args)
        .current_dir(dir)
        .env_remove("BD_SYNC_REMOTE")
        .env("BD_JSON_ENVELOPE", "1")
        .output()
        .expect("spawn bd");
    assert!(
        out.status.success(),
        "bd {args:?} failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    serde_json::from_slice(&out.stdout).unwrap_or(Value::Null)
}

fn create(dir: &Path, title: &str, extra: &[&str]) -> String {
    let mut args = vec!["create", title, "--json"];
    args.extend_from_slice(extra);
    let v = bd(dir, &args);
    let data = v.get("data").unwrap_or(&v);
    data["id"].as_str().expect("id").to_string()
}

/// The blocked titles, read both ways: every row from bd, and (as
/// with an active watcher, Native-02 B2) the rows of a full list read
/// with only `bd blocked` asked. Both must agree.
async fn blocked_titles(dir: &Path) -> Vec<String> {
    let titles = |rows: Vec<tauri_app_lib::beads_export_for_tests::IssueRow>| {
        let mut titles: Vec<String> = rows.into_iter().map(|i| i.title).collect();
        titles.sort();
        titles
    };
    let via_bd = titles(
        blocked_via_bd(dir.display().to_string())
            .await
            .expect("blocked_via_bd"),
    );
    let all = match runner::run_bd(&FULL_LIST_ARGV, dir)
        .await
        .expect("full list")
    {
        runner::BdOutput::Json { value } => envelope::extract_issues(value).expect("issues"),
        runner::BdOutput::Text { value } => panic!("expected JSON, got {value}"),
    };
    let from_rows = titles(blocked_among(all.iter(), dir).await.expect("blocked_among"));
    assert_eq!(from_rows, via_bd, "snapshot rows and bd rows disagree");
    via_bd
}

#[tokio::test]
async fn blocked_matrix_matches_bd() {
    if common::skip_if_no_bd() {
        return;
    }
    let tmp = TempDir::new().expect("tempdir");
    let dir = tmp.path();
    assert!(Command::new("git")
        .args(["init", "-q"])
        .current_dir(dir)
        .status()
        .expect("git")
        .success());
    bd(dir, &["init", "--quiet", "--prefix", "bm"]);
    let epic = create(dir, "epic", &["--type", "epic"]);
    let open_blocker = create(dir, "open-blocker", &[]);
    let closed_blocker = create(dir, "closed-blocker", &[]);
    let by_open = create(dir, "by-open", &[]);
    let by_closed = create(dir, "by-closed", &[]);
    let child = create(dir, "child", &[]);
    let related = create(dir, "related", &[]);
    let manual = create(dir, "manual", &[]);
    bd(dir, &["dep", "add", &by_open, &open_blocker]);
    bd(dir, &["dep", "add", &by_closed, &closed_blocker]);
    bd(dir, &["close", &closed_blocker]);
    bd(
        dir,
        &["dep", "add", &child, &epic, "--type", "parent-child"],
    );
    bd(
        dir,
        &["dep", "add", &related, &open_blocker, "--type", "related"],
    );
    bd(dir, &["update", &manual, "--status", "blocked"]);
    // The manual blockade plus a dependency on the same issue: once.
    bd(dir, &["dep", "add", &manual, &open_blocker]);

    assert_eq!(blocked_titles(dir).await, vec!["by-open", "manual"]);

    bd(dir, &["close", &open_blocker]);
    assert_eq!(blocked_titles(dir).await, vec!["manual"]);
}
