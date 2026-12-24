//! CLI contract against real bd (Collier-Native-01 F02): the shapes
//! the app parses for lists, table hashes, blocked sets and empty
//! results. The nightly bd matrix runs this for the oldest supported
//! bd, the version E2E pins and the newest release; it skips when bd
//! is missing unless `COLLIER_REQUIRE_BD` is set.

use std::process::Command;

use serde_json::Value;
use tauri_app_lib::beads_export_for_tests::{envelope, ready_blocked, remote_poll, runner};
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
