//! Detail parity against real bd (Native-02 B3): the issue the
//! watcher's snapshot holds from its full list read must say what
//! `bd show` says, so the detail drawer can be answered from the
//! snapshot. Skips when bd is missing unless `COLLIER_REQUIRE_BD` is
//! set.

use serde_json::Value;
use tauri_app_lib::beads_export_for_tests::{
    envelope, runner, show_via_bd, watch_batch, FULL_LIST_ARGV,
};
use tempfile::TempDir;

mod common;

/// What the two sources may differ in, and why:
/// - `dependents`: bd list never sends them and bd show only in some
///   versions; the frontend reads them from the dependents view.
/// - `dependent_count`: bd show counts children of an epic, bd list
///   (the list's and the badge's meaning) only blocking edges.
const NOT_COMPARED: [&str; 2] = ["dependents", "dependent_count"];

fn comparable(issue: &impl serde::Serialize) -> Value {
    let mut value = serde_json::to_value(issue).expect("issue serialises");
    let fields = value.as_object_mut().expect("an issue is an object");
    for field in NOT_COMPARED {
        fields.remove(field);
    }
    // Edge order is not part of the contract.
    if let Some(Value::Array(edges)) = fields.get_mut("dependencies") {
        edges.sort_by_key(|edge| edge["dependency_id"].as_str().map(str::to_owned));
    }
    value
}

#[tokio::test]
async fn the_snapshot_detail_says_what_bd_show_says() {
    if common::skip_if_no_bd() {
        return;
    }
    let tmp = TempDir::new().expect("tempdir");
    let dir = common::run_fixture(&tmp);
    let cwd = dir.to_string_lossy().into_owned();

    let read = match runner::run_bd(&FULL_LIST_ARGV, &dir)
        .await
        .expect("full list read")
    {
        runner::BdOutput::Json { value } => envelope::extract_issues(value).expect("issues"),
        runner::BdOutput::Text { value } => panic!("expected JSON, got {value}"),
    };
    let ids: Vec<String> = read.iter().map(|issue| issue.id.clone()).collect();
    assert_eq!(ids.len(), 25, "fixture issues");
    let snapshot = watch_batch::fold(None, 1, &cwd, read, false).snapshot;

    let mut with_text = 0;
    let mut with_edges = 0;
    for id in &ids {
        let shown = show_via_bd(&cwd, id).await.expect("bd show");
        let held = snapshot.detail(id).expect("the snapshot holds every id");
        with_text += usize::from(held.description.is_some());
        with_edges += usize::from(!held.dependencies.is_empty());
        assert_eq!(comparable(&held), comparable(&shown), "issue {id}");
    }
    // The fixture must exercise what a row lacks.
    assert!(with_text > 0, "no fixture issue has a description");
    assert!(with_edges > 0, "no fixture issue has a dependency");
}
