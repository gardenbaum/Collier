//! bd 1.5 schema gate: recognise the refusal, back up, migrate, adopt.
//!
//! bd 1.5 no longer migrates a 1.4 database on its own. Every command
//! fails with a `migrate_consent` JSON object on stderr until the
//! operator runs `bd migrate schema`, which is one-way: older bd
//! releases refuse the migrated database (they report `schema_skew`).
//! A database with a Dolt remote is migrated on one clone only; the
//! other clones take it with `bd dolt pull`.
//!
//! Collier never migrates by itself. `detect` reports the gate, the
//! frontend asks, and [`bd_migrate_schema`] copies `.beads` to the
//! app's data folder before it runs the migration.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use specta::Type;

use crate::beads::runner;
use crate::beads::storage::{read_storage, StorageMode};
use crate::beads::{BdError, BdResult};

/// Why bd refuses the workspace's database, parsed from its stderr.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SchemaGate {
    /// The database is older than the installed bd and needs the
    /// operator's one-way consent (`bd migrate schema`).
    Consent {
        current_version: u32,
        required_version: u32,
        /// bd called the database remote-backed: migrate on one clone
        /// and push, or pull a migration another clone pushed.
        remote_backed: bool,
        /// Proxied-server workspaces need `--force` and every other
        /// client stopped.
        proxied: bool,
    },
    /// A newer bd migrated the database: the installed bd is too old.
    Ahead {
        database_version: u32,
        bd_version: u32,
    },
}

/// The first JSON object in `text` (bd prints notes before it).
fn first_json_object(text: &str) -> Option<Value> {
    let start = text.find('{')?;
    let end = text.rfind('}')?;
    serde_json::from_str(text.get(start..=end)?).ok()
}

fn as_u32(value: Option<&Value>) -> Option<u32> {
    value
        .and_then(Value::as_u64)
        .and_then(|n| u32::try_from(n).ok())
}

/// The schema gate bd reported in `text` (stderr or stdout), if any.
pub fn parse_gate(text: &str) -> Option<SchemaGate> {
    let value = first_json_object(text)?;
    // With `BD_JSON_ENVELOPE`, bd puts `error`/`hint` under `data` and
    // the gate beside it; without, everything is flat.
    let field = |key: &str| {
        value
            .get(key)
            .or_else(|| value.get("data").and_then(|d| d.get(key)))
    };
    if let Some(consent) = field("migrate_consent") {
        return Some(SchemaGate::Consent {
            current_version: as_u32(consent.get("current_version"))?,
            required_version: as_u32(consent.get("required_version"))?,
            remote_backed: text.contains("remote-backed"),
            proxied: false,
        });
    }
    if let Some(skew) = field("schema_skew") {
        return Some(SchemaGate::Ahead {
            database_version: as_u32(skew.get("current_version"))?,
            bd_version: as_u32(skew.get("required_version"))?,
        });
    }
    None
}

/// The gate of a failed bd call: the JSON sits on stderr, or on stdout
/// inside the envelope Collier asks for, while bd's "remote-backed"
/// note always goes to stderr.
pub fn gate_from_output(stderr: &str, stdout: &str) -> Option<SchemaGate> {
    match parse_gate(stderr).or_else(|| parse_gate(stdout))? {
        SchemaGate::Consent {
            current_version,
            required_version,
            remote_backed,
            proxied,
        } => Some(SchemaGate::Consent {
            current_version,
            required_version,
            remote_backed: remote_backed || stderr.contains("remote-backed"),
            proxied,
        }),
        ahead => Some(ahead),
    }
}

/// `gate` with the workspace's storage mode filled in.
pub fn with_storage(cwd: &Path, gate: SchemaGate) -> Option<SchemaGate> {
    match gate {
        SchemaGate::Consent {
            current_version,
            required_version,
            remote_backed,
            ..
        } => Some(SchemaGate::Consent {
            current_version,
            required_version,
            remote_backed,
            proxied: read_storage(cwd).mode == StorageMode::ProxiedServer,
        }),
        ahead => Some(ahead),
    }
}

/// What [`bd_migrate_schema`] did.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct MigrationOutcome {
    /// Copy of `.beads` taken before the migration.
    pub backup_path: String,
    /// The migrated database was pushed to its Dolt remote.
    pub pushed: bool,
    /// Push failed; the migration itself went through.
    pub push_error: Option<String>,
}

/// Lock files, sockets and server state that must not be copied.
fn skip_in_backup(name: &str) -> bool {
    name.ends_with(".lock") || name.ends_with(".sock") || name == "dolt-server.pid"
}

fn copy_tree(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let name = entry.file_name();
        if skip_in_backup(&name.to_string_lossy()) {
            continue;
        }
        let kind = entry.file_type()?;
        let target = to.join(&name);
        if kind.is_dir() {
            copy_tree(&entry.path(), &target)?;
        } else if kind.is_file() {
            std::fs::copy(entry.path(), &target)?;
        }
    }
    Ok(())
}

/// Where the database to back up lives, or why Collier cannot copy it.
fn backup_sources(repo: &Path) -> BdResult<Vec<(PathBuf, &'static str)>> {
    use crate::beads::storage::{read_storage, StorageMode};
    let mut beads = repo.join(".beads");
    if !beads.is_dir() {
        return Err(BdError::NotARepo {
            path: repo.to_string_lossy().into_owned(),
        });
    }
    // A worktree keeps only a pointer to the main repository's `.beads`.
    if let Ok(target) = std::fs::read_to_string(beads.join("redirect")) {
        let target = target.trim();
        let resolved = beads.join(target);
        beads = if Path::new(target).is_absolute() {
            PathBuf::from(target)
        } else {
            resolved
        };
        if !beads.is_dir() {
            return Err(BdError::InvalidInput {
                message: format!(
                    "the redirect in .beads points to {}, which does not exist",
                    beads.display()
                ),
            });
        }
    }
    let storage = read_storage(beads.parent().unwrap_or(repo));
    let local_server = storage
        .server_host
        .as_deref()
        .is_none_or(|h| matches!(h, "127.0.0.1" | "localhost" | "::1"));
    match storage.mode {
        StorageMode::Embedded => Ok(vec![(beads, "")]),
        StorageMode::SharedServer => {
            let shared = dirs_home()
                .map(|h| h.join(".beads").join("shared-server"))
                .filter(|p| p.is_dir())
                .ok_or_else(|| BdError::InvalidInput {
                    message: "the shared server's data (~/.beads/shared-server) was not found; \
                              back it up yourself before migrating"
                        .into(),
                })?;
            Ok(vec![(beads, ""), (shared, "shared-server")])
        }
        StorageMode::Server | StorageMode::ProxiedServer
            if local_server && beads.join("dolt").is_dir() =>
        {
            Ok(vec![(beads, "")])
        }
        StorageMode::Http => Err(BdError::InvalidInput {
            message: "this workspace has no local database (bd connect); migrate on the server"
                .into(),
        }),
        _ => Err(BdError::InvalidInput {
            message: format!(
                "the database lives on {} and Collier cannot copy it; back it up there \
                 (for example with dolt backup) and run bd migrate schema yourself",
                storage.server_host.as_deref().unwrap_or("a Dolt server")
            ),
        }),
    }
}

fn dirs_home() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
}

/// Copy the database (`.beads`, followed through a worktree redirect,
/// plus the shared server's data where it is used) to
/// `<backups>/<repo-name>-<timestamp>`. Refuses when the data lives on
/// another host, so the one-way migration never runs without a copy.
pub fn back_up(repo: &Path, backups: &Path, stamp: &str) -> BdResult<PathBuf> {
    let sources = backup_sources(repo)?;
    let name = repo
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "workspace".into());
    let target = backups.join(format!("{name}-{stamp}"));
    for (source, sub) in sources {
        let to = if sub.is_empty() {
            target.clone()
        } else {
            target.join(sub)
        };
        copy_tree(&source, &to).map_err(|e| BdError::IoError {
            message: format!("backup of {} failed: {e}", source.display()),
        })?;
    }
    Ok(target)
}

fn io(message: String) -> BdError {
    BdError::IoError { message }
}

/// Back up `.beads` into `backups`, then run `bd migrate schema` (with
/// `--force` for a proxied server or a remote-backed clone the user
/// named as the single migrator) and push a remote-backed database.
/// The command lives in `commands::schema_migration`, which knows the
/// app's data folder.
pub async fn migrate_schema(
    cwd: &Path,
    backups: PathBuf,
    force: bool,
    push: bool,
    write_lock: &crate::beads::lock::WriteLock,
) -> BdResult<MigrationOutcome> {
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S").to_string();
    let repo = cwd.to_path_buf();
    let backup = tokio::task::spawn_blocking(move || back_up(&repo, &backups, &stamp))
        .await
        .map_err(|e| io(format!("backup: {e}")))??;

    let mut args = vec!["migrate", "schema", "--json"];
    if force {
        args.push("--force");
    }
    runner::run_bd_locked(write_lock, &args, cwd).await?;

    let (pushed, push_error) = if push {
        match runner::run_bd_network(&["dolt", "push"], cwd).await {
            Ok(_) => (true, None),
            Err(e) => (false, Some(format!("{e:?}"))),
        }
    } else {
        (false, None)
    };
    Ok(MigrationOutcome {
        backup_path: backup.to_string_lossy().into_owned(),
        pushed,
        push_error,
    })
}

/// `bd dolt pull`: takes a migration another clone already pushed.
#[tauri::command]
pub async fn bd_migrate_adopt(cwd: String) -> BdResult<()> {
    runner::run_bd_network(&["dolt", "pull"], Path::new(&cwd)).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const CONSENT: &str = r#"Smart gate (BD_SMART_GATE): auto-applying 1 pending deterministic schema migration to a remote-backed database (v74, remote at same version). Run `bd dolt push` after.
{
  "error": "database schema is at v74; this bd requires v75",
  "migrate_consent": {"current_version": 74, "human_decision_required": true, "pending": 1, "required_version": 75},
  "schema_version": 1
}"#;

    #[test]
    fn reads_the_consent_gate_and_its_remote() {
        assert_eq!(
            parse_gate(CONSENT),
            Some(SchemaGate::Consent {
                current_version: 74,
                required_version: 75,
                remote_backed: true,
                proxied: false,
            })
        );
        let local = CONSENT.lines().skip(1).collect::<Vec<_>>().join("\n");
        assert!(matches!(
            parse_gate(&local),
            Some(SchemaGate::Consent {
                remote_backed: false,
                ..
            })
        ));
    }

    #[test]
    fn reads_an_enveloped_gate_on_stdout_with_the_note_on_stderr() {
        let stdout = r#"{"data":{"error":"x"},"migrate_consent":{"current_version":74,"required_version":75},"schema_version":1}"#;
        let stderr = "Smart gate (BD_SMART_GATE): auto-applying 1 pending migration to a remote-backed database";
        assert_eq!(
            gate_from_output(stderr, stdout),
            Some(SchemaGate::Consent {
                current_version: 74,
                required_version: 75,
                remote_backed: true,
                proxied: false,
            })
        );
    }

    #[test]
    fn reads_the_skew_of_an_older_bd() {
        let skew = r#"{"error":"schema version mismatch","schema_skew":{"current_version":75,"delta":1,"required_version":74},"schema_version":1}"#;
        assert_eq!(
            parse_gate(skew),
            Some(SchemaGate::Ahead {
                database_version: 75,
                bd_version: 74,
            })
        );
    }

    #[test]
    fn other_failures_are_no_gate() {
        assert_eq!(parse_gate("Error: issue x not found"), None);
        assert_eq!(parse_gate(r#"{"error":"issue x not found"}"#), None);
    }

    #[test]
    fn backup_copies_beads_without_locks() {
        let repo = tempfile::tempdir().expect("repo");
        let beads = repo.path().join(".beads");
        std::fs::create_dir_all(beads.join("embeddeddolt/db")).expect("mkdir");
        std::fs::write(beads.join("embeddeddolt/db/data"), b"rows").expect("data");
        std::fs::write(beads.join("embeddeddolt.gate.lock"), b"").expect("lock");
        let backups = tempfile::tempdir().expect("backups");
        let target = back_up(repo.path(), backups.path(), "20270101-000000").expect("backup");
        assert_eq!(
            std::fs::read(target.join("embeddeddolt/db/data")).expect("copied"),
            b"rows"
        );
        assert!(!target.join("embeddeddolt.gate.lock").exists());
    }
    #[test]
    fn backup_follows_a_worktree_redirect() {
        let main = tempfile::tempdir().expect("main");
        std::fs::create_dir_all(main.path().join(".beads/embeddeddolt")).expect("mkdir");
        std::fs::write(main.path().join(".beads/embeddeddolt/data"), "x").expect("write");
        let worktree = tempfile::tempdir().expect("worktree");
        std::fs::create_dir_all(worktree.path().join(".beads")).expect("mkdir");
        std::fs::write(
            worktree.path().join(".beads/redirect"),
            format!("{}\n", main.path().join(".beads").display()),
        )
        .expect("write");
        let backups = tempfile::tempdir().expect("backups");
        let target = back_up(worktree.path(), backups.path(), "s").expect("backup");
        assert!(target.join("embeddeddolt/data").is_file());
    }

    #[test]
    fn backup_refuses_a_database_on_another_host() {
        let repo = tempfile::tempdir().expect("repo");
        std::fs::create_dir_all(repo.path().join(".beads")).expect("mkdir");
        std::fs::write(
            repo.path().join(".beads/metadata.json"),
            r#"{"backend":"dolt","dolt_mode":"server","dolt_server_host":"db.example.com"}"#,
        )
        .expect("write");
        let backups = tempfile::tempdir().expect("backups");
        let err = back_up(repo.path(), backups.path(), "s").expect_err("refused");
        assert!(format!("{err:?}").contains("db.example.com"));
        std::fs::write(
            repo.path().join(".beads/metadata.json"),
            r#"{"backend":"http"}"#,
        )
        .expect("write");
        assert!(back_up(repo.path(), backups.path(), "s").is_err());
    }
}
