//! bd 1.5 schema gate against real binaries: a database made by an
//! older bd is refused with `migrate_consent` until `bd migrate schema`
//! runs, and the older bd then reports `schema_skew`. Both answers must
//! parse into the `SchemaGate` the migration dialog shows.
//!
//! Needs two bd binaries: `COLLIER_BD_OLD` (1.4.x) and `COLLIER_BD_NEW`
//! (1.5+). The bd matrix job `schema gate` sets them; elsewhere the
//! test skips.

use std::path::{Path, PathBuf};
use std::process::Command;

use tauri_app_lib::beads_export_for_tests::migrate::{back_up, parse_gate, SchemaGate};
use tempfile::TempDir;

fn binaries() -> Option<(PathBuf, PathBuf)> {
    let old = std::env::var_os("COLLIER_BD_OLD").map(PathBuf::from);
    let new = std::env::var_os("COLLIER_BD_NEW").map(PathBuf::from);
    match (old, new) {
        (Some(old), Some(new)) => Some((old, new)),
        _ => {
            eprintln!("SKIP: COLLIER_BD_OLD / COLLIER_BD_NEW not set");
            None
        }
    }
}

fn bd(bin: &Path, dir: &Path, args: &[&str]) -> std::process::Output {
    Command::new(bin)
        .args(args)
        .current_dir(dir)
        .env_remove("BD_SYNC_REMOTE")
        .env_remove("BD_ALLOW_MIGRATE")
        .env("BD_NON_INTERACTIVE", "1")
        // Collier always asks for the envelope (runner::build_bd_command).
        .env("BD_JSON_ENVELOPE", "1")
        .output()
        .expect("bd runs")
}

#[test]
fn an_old_database_asks_for_consent_and_a_migrated_one_is_ahead_of_the_old_bd() {
    let Some((old, new)) = binaries() else { return };
    let ws = TempDir::new().expect("tempdir");
    let dir = ws.path();
    assert!(Command::new("git")
        .arg("init")
        .arg("-q")
        .current_dir(dir)
        .status()
        .expect("git")
        .success());
    assert!(
        bd(&old, dir, &["init", "--quiet", "--prefix", "gate"])
            .status
            .success(),
        "old bd init"
    );
    assert!(
        bd(&old, dir, &["create", "Gate check", "--json"])
            .status
            .success(),
        "old bd create"
    );

    let refused = bd(&new, dir, &["list", "--json"]);
    assert!(!refused.status.success(), "new bd refuses the old database");
    let gate = parse_gate(&String::from_utf8_lossy(&refused.stderr));
    let Some(SchemaGate::Consent {
        current_version,
        required_version,
        remote_backed,
        ..
    }) = gate
    else {
        panic!("expected a consent gate, got {gate:?}");
    };
    assert!(current_version < required_version);
    assert!(!remote_backed, "no Dolt remote configured");

    let backups = TempDir::new().expect("backups");
    let copy = back_up(dir, backups.path(), "test").expect("backup");
    assert!(copy.join("metadata.json").exists(), "backup holds .beads");

    let migrated = bd(&new, dir, &["migrate", "schema", "--json"]);
    assert!(
        migrated.status.success(),
        "migrate schema: {}",
        String::from_utf8_lossy(&migrated.stderr)
    );
    assert!(
        bd(&new, dir, &["list", "--json"]).status.success(),
        "new bd opens the migrated database"
    );

    let skew = bd(&old, dir, &["list", "--json"]);
    assert!(
        !skew.status.success(),
        "old bd refuses the migrated database"
    );
    let gate = parse_gate(&String::from_utf8_lossy(&skew.stderr));
    assert!(
        matches!(gate, Some(SchemaGate::Ahead { .. })),
        "expected an ahead gate, got {gate:?}"
    );
}
