//! CLI contract against real bd (Collier-Native-01 F02): the shapes
//! the app parses for lists, table hashes, blocked sets and empty
//! results. The nightly bd matrix runs this for the oldest supported
//! bd, the version E2E pins and the newest release; it skips when bd
//! is missing unless `COLLIER_REQUIRE_BD` is set.

use std::process::Command;

use serde_json::Value;
use tauri_app_lib::beads_export_for_tests::{
    envelope, merge_slot, molecules, ready_blocked, remote_poll, runner, show_history, watch_batch,
    FULL_LIST_ARGV,
};
use tempfile::TempDir;

mod common;

async fn bd_json(dir: &std::path::Path, args: &[&str]) -> Value {
    let mut argv = args.to_vec();
    argv.push("--json");
    match runner::run_bd(&argv, dir).await.expect("bd call succeeds") {
        runner::BdOutput::Json { value } => value,
        runner::BdOutput::Text { value } => panic!("expected JSON from {args:?}, got {value}"),
    }
}

fn bd_version() -> String {
    Command::new("bd")
        .arg("--version")
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .unwrap_or_default()
}

#[tokio::test]
async fn list_rows_parse_and_an_empty_result_is_an_empty_list() {
    if common::skip_if_no_bd() {
        return;
    }
    eprintln!("bd under test: {}", bd_version());
    let tmp = TempDir::new().expect("tempdir");
    let dir = common::run_fixture(&tmp);

    let all = envelope::extract_issues(bd_json(&dir, &["list", "--all"]).await)
        .expect("bd list --all parses into issues");
    assert_eq!(all.len(), 25, "fixture issues");

    let none = envelope::extract_issues(
        bd_json(&dir, &["list", "--all", "--label", "no-such-label-f02"]).await,
    )
    .expect("an empty bd list parses");
    assert!(none.is_empty(), "no issue carries the label: {none:?}");
}

#[tokio::test]
async fn blocked_set_parses_from_real_output() {
    if common::skip_if_no_bd() {
        return;
    }
    let tmp = TempDir::new().expect("tempdir");
    let dir = common::run_fixture(&tmp);
    let blocked = ready_blocked::blocked_via_bd(dir.to_string_lossy().into_owned())
        .await
        .expect("bd blocked parses");
    assert!(
        !blocked.is_empty(),
        "the fixture has blocked issues (manual and by dependency)"
    );
}

#[tokio::test]
async fn table_hashes_parse_and_move_after_a_write() {
    if common::skip_if_no_bd() {
        return;
    }
    let tmp = TempDir::new().expect("tempdir");
    let dir = common::run_fixture(&tmp);

    // Embedded storage has no `bd sql`: the probe must then fail as
    // "unsupported" (not transient), so the watcher keeps file signals
    // and never polls in a loop (C04). With SQL, the hashes must parse.
    let mut probe = None;
    for tables in remote_poll::table_sets() {
        let query = remote_poll::hash_query(tables);
        match runner::run_bd(&["sql", "--json", &query], &dir).await {
            Ok(runner::BdOutput::Json { value }) => {
                let hashes = remote_poll::parse_hashes(&value, tables.len());
                if let Some(hashes) = hashes {
                    probe = Some((query, tables.len(), hashes));
                    break;
                }
            }
            Err(tauri_app_lib::beads_export_for_tests::BdError::NonZeroExit {
                stderr,
                stdout,
                ..
            }) => {
                assert!(
                    !remote_poll::is_transient_failure(&stderr)
                        && !remote_poll::is_transient_failure(&stdout),
                    "an unsupported probe must not look transient: {stderr} {stdout}"
                );
            }
            other => panic!("unexpected hash probe answer: {other:?}"),
        }
    }
    let Some((query, count, before)) = probe else {
        eprintln!(
            "bd {}: hash probe unsupported here (embedded)",
            bd_version()
        );
        return;
    };

    let ids = common::load_ids(&dir);
    let id = ids
        .values()
        .next()
        .and_then(Value::as_str)
        .expect("a fixture id")
        .to_string();
    runner::run_bd(&["update", &id, "--title", "F02 hash probe"], &dir)
        .await
        .expect("bd update");

    let after = match runner::run_bd(&["sql", "--json", &query], &dir).await {
        Ok(runner::BdOutput::Json { value }) => remote_poll::parse_hashes(&value, count),
        other => panic!("hash probe after write: {other:?}"),
    }
    .expect("hashes after write parse");
    assert_ne!(before, after, "a title change moves the issues hash");
}

/// Collier-e9u: `bd show` counts parent-child children in
/// `dependent_count` and sends no `dependents` array. An epic's task
/// and the `event` record `bd set-state` adds must not read as
/// "blocks N"; only the real `blocks` edge counts.
#[tokio::test]
async fn detail_blocks_count_leaves_out_children_and_state_events() {
    if common::skip_if_no_bd() {
        return;
    }
    let tmp = TempDir::new().expect("tempdir");
    let dir = common::run_fixture(&tmp);
    let cwd = dir.to_string_lossy().into_owned();
    let new_id = |value: Value| -> String {
        value
            .pointer("/data/id")
            .or_else(|| value.pointer("/id"))
            .and_then(Value::as_str)
            .expect("bd create returns the new id")
            .to_string()
    };

    let epic = new_id(bd_json(&dir, &["create", "E9U epic", "-t", "epic"]).await);
    bd_json(&dir, &["create", "E9U child", "--parent", &epic]).await;
    let blocked = new_id(bd_json(&dir, &["create", "E9U blocked"]).await);
    runner::run_bd(&["dep", "add", &blocked, &epic], &dir)
        .await
        .expect("bd dep add");
    runner::run_bd(
        &["set-state", &epic, "phase=review", "--reason", "e9u"],
        &dir,
    )
    .await
    .expect("bd set-state");

    let shown = show_history::show_via_bd(&cwd, &epic)
        .await
        .expect("bd show parses");
    assert_eq!(
        shown.dependent_count, 1,
        "only the blocks edge counts, not the child or the state event"
    );

    // The detail drawer is answered from the watcher's snapshot when
    // it is current (Native-02 B3): the full list must agree.
    let read = match runner::run_bd(&FULL_LIST_ARGV, &dir)
        .await
        .expect("full list read")
    {
        runner::BdOutput::Json { value } => envelope::extract_issues(value).expect("issues"),
        runner::BdOutput::Text { value } => panic!("expected JSON, got {value}"),
    };
    let snapshot = watch_batch::fold(None, 1, &cwd, read, false).snapshot;
    let held = snapshot.detail(&epic).expect("the snapshot holds the epic");
    assert_eq!(held.dependent_count, 1, "the snapshot's detail agrees");
}

/// `bd merge-slot`: missing, created, held, released (Wave C, package 1).
#[tokio::test]
async fn merge_slot_round_trip_parses() {
    if common::skip_if_no_bd() {
        return;
    }
    let tmp = TempDir::new().expect("tempdir");
    let dir = common::run_fixture(&tmp);
    let check = || async {
        merge_slot::parse_check(&bd_json(&dir, &["merge-slot", "check"]).await)
            .expect("merge-slot check parses")
    };
    assert!(!check().await.exists, "no slot before create");
    bd_json(&dir, &["merge-slot", "create"]).await;
    let free = check().await;
    assert!(free.exists && free.holder.is_none(), "{free:?}");
    bd_json(&dir, &["merge-slot", "acquire", "--holder", "agent-a"]).await;
    merge_slot::settle(
        runner::run_bd(
            &[
                "merge-slot",
                "acquire",
                "--holder",
                "agent-b",
                "--wait",
                "--json",
            ],
            &dir,
        )
        .await,
    )
    .expect("queued behind agent-a");
    let held = check().await;
    assert_eq!(held.holder.as_deref(), Some("agent-a"));
    assert_eq!(held.waiters, vec!["agent-b".to_owned()]);
    bd_json(&dir, &["merge-slot", "release"]).await;
    assert!(check().await.holder.is_none(), "released");
}

/// Wave C package 4: `bd mol progress`, `current` and `stale` on a
/// poured formula parse into the runs Collier shows.
#[tokio::test]
async fn formula_run_progress_parses() {
    if common::skip_if_no_bd() {
        return;
    }
    let tmp = TempDir::new().expect("tempdir");
    let dir = common::run_fixture(&tmp);
    let formulas = dir.join(".beads/formulas");
    std::fs::create_dir_all(&formulas).expect("formulas dir");
    std::fs::write(
        formulas.join("ship.formula.json"),
        r#"{"formula":"ship","version":1,"type":"workflow","steps":[
            {"id":"build","title":"Build"},
            {"id":"test","title":"Test","needs":["build"]}]}"#,
    )
    .expect("formula");
    let poured = bd_json(&dir, &["mol", "pour", "ship"]).await;
    let root = poured
        .get("data")
        .unwrap_or(&poured)
        .get("new_epic_id")
        .and_then(Value::as_str)
        .expect("new_epic_id")
        .to_owned();
    let list =
        molecules::parse_molecule_list(&bd_json(&dir, &["list", "--type", "molecule"]).await);
    assert!(list.iter().any(|(id, _)| id == &root), "{list:?}");
    let progress = bd_json(&dir, &["mol", "progress", &root]).await;
    let run = molecules::parse_progress(&root, "", &progress, false);
    assert_eq!((run.total, run.completed), (2, 0), "{run:?}");
    let steps = molecules::parse_steps(&bd_json(&dir, &["mol", "current", &root]).await);
    assert_eq!(steps.len(), 2, "{steps:?}");
    assert!(steps.iter().any(|s| s.state == "ready"), "{steps:?}");
    let stale = molecules::parse_stale(&bd_json(&dir, &["mol", "stale"]).await);
    assert!(!stale.contains(&root));
}
