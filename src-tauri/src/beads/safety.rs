//! Safety net for a workspace (wave «Sicherheitsnetz und Vorlagen»,
//! package 1): Dolt backups, JSONL export and import, and bd's health
//! checks.
//!
//! - Backups (`bd backup init|sync|status`) copy the whole Dolt
//!   database, history included, to a folder. bd refuses them on a
//!   server it does not own; that error reaches the user as is.
//! - Export (`bd export -o`) writes the issues as JSONL; import
//!   (`bd import`) upserts them. Collier always runs the import as a
//!   dry run first so the user sees what would change.
//! - Health (`bd doctor`) runs in full on server workspaces. Embedded
//!   mode supports only some checks, so Collier falls back to
//!   `--check=conventions` there.

use crate::beads::storage::{read_storage, StorageMode};
use crate::beads::{runner, BdError, BdResult};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use specta::Type;
use std::path::{Path, PathBuf};

/// Where the workspace is backed up and when that last happened.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BackupStatus {
    pub configured: bool,
    /// `file:///…` or a DoltHub URL, as bd reports it.
    pub destination: Option<String>,
    /// RFC 3339 time of the last successful sync.
    pub last_sync: Option<String>,
}

/// Counts from `bd import --json` (dry run or real).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportOutcome {
    pub created: u32,
    pub updated: u32,
    pub unchanged: u32,
    pub skipped: u32,
    /// Project knowledge entries (`bd remember`) in the file; bd
    /// writes each one, replacing a note under the same key.
    pub memories: u32,
    pub dry_run: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum HealthStatus {
    Ok,
    Warning,
    Error,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HealthCheck {
    pub name: String,
    pub status: HealthStatus,
    pub message: String,
    /// bd's suggested remedy, usually a command.
    pub fix: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HealthReport {
    pub checks: Vec<HealthCheck>,
    /// True when bd could only run the reduced embedded-mode checks.
    pub limited: bool,
}

/// bd answers some commands (`backup status`) without the envelope
/// even in envelope mode; accept both shapes.
fn data(value: &Value) -> &Value {
    value.get("data").unwrap_or(value)
}

fn non_empty(value: &Value) -> Option<String> {
    value
        .as_str()
        .filter(|s| !s.is_empty() && !s.starts_with("0001-01-01"))
        .map(str::to_owned)
}

fn parse_backup_status(value: &Value) -> BackupStatus {
    let dolt = &data(value)["dolt"];
    BackupStatus {
        configured: dolt["configured"].as_bool().unwrap_or(false),
        destination: non_empty(&dolt["backup_url"]),
        last_sync: non_empty(&dolt["last_sync"]),
    }
}

fn parse_import(value: &Value) -> ImportOutcome {
    let d = data(value);
    let count = |key: &str| {
        d[key]
            .as_u64()
            .and_then(|n| u32::try_from(n).ok())
            .unwrap_or(0)
    };
    ImportOutcome {
        created: count("created"),
        updated: count("updated"),
        unchanged: count("unchanged"),
        skipped: count("skipped"),
        memories: count("memories"),
        dry_run: d["dry_run"].as_bool().unwrap_or(false),
    }
}

fn parse_status(raw: &str) -> HealthStatus {
    match raw {
        "ok" | "pass" | "passed" => HealthStatus::Ok,
        "error" | "fail" | "failed" => HealthStatus::Error,
        _ => HealthStatus::Warning,
    }
}

fn parse_checks(value: &Value) -> Vec<HealthCheck> {
    let checks = data(value)["checks"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    checks
        .iter()
        .filter_map(|c| {
            Some(HealthCheck {
                name: c["name"].as_str()?.to_owned(),
                status: parse_status(c["status"].as_str().unwrap_or("warning")),
                message: c["message"].as_str().unwrap_or_default().to_owned(),
                fix: non_empty(&c["fix"]),
            })
        })
        .collect()
}

fn is_unsupported(value: &Value) -> bool {
    data(value)["unsupported"].as_bool().unwrap_or(false)
}

fn expect_json(output: runner::BdOutput, command: &str) -> BdResult<Value> {
    match output {
        runner::BdOutput::Json { value } => Ok(value),
        runner::BdOutput::Text { value } => Err(BdError::ParseError {
            message: format!("bd {command}: expected JSON, got {value}"),
        }),
    }
}

fn require_absolute(path: &str, what: &str) -> BdResult<()> {
    if path.is_empty() || !Path::new(path).is_absolute() {
        return Err(BdError::InvalidInput {
            message: format!("{what} must be an absolute path"),
        });
    }
    Ok(())
}

/// `bd backup status --json`.
#[tauri::command]
pub async fn bd_backup_status(cwd: String) -> BdResult<BackupStatus> {
    let value = runner::run_bd_json(&["backup", "status", "--json"], Path::new(&cwd)).await?;
    Ok(parse_backup_status(&value))
}

/// Backs the workspace up. With `destination`, first points bd at that
/// folder (`bd backup init`); then pushes the database there
/// (`bd backup sync`). Returns the status afterwards.
#[tauri::command]
pub async fn bd_backup_sync(
    cwd: String,
    destination: Option<String>,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<BackupStatus> {
    let path = PathBuf::from(&cwd);
    if let Some(dest) = destination.as_deref() {
        require_absolute(dest, "backup folder")?;
        runner::run_bd_locked(&write_lock, &["backup", "init", dest, "--json"], &path).await?;
    }
    runner::run_bd_locked(&write_lock, &["backup", "sync", "--json"], &path).await?;
    let value = runner::run_bd_json(&["backup", "status", "--json"], &path).await?;
    Ok(parse_backup_status(&value))
}

/// `bd export -o <file>`: issues as JSONL, memories only on request.
/// Returns the number of exported lines.
#[tauri::command]
pub async fn bd_export_jsonl(cwd: String, file: String, include_memories: bool) -> BdResult<u32> {
    require_absolute(&file, "export file")?;
    let mut args = vec!["export", "-o", file.as_str()];
    if include_memories {
        args.push("--include-memories");
    }
    runner::run_bd(&args, Path::new(&cwd)).await?;
    let text = tokio::fs::read_to_string(&file)
        .await
        .map_err(|e| BdError::IoError {
            message: format!("read export {file}: {e}"),
        })?;
    Ok(u32::try_from(text.lines().filter(|l| !l.trim().is_empty()).count()).unwrap_or(u32::MAX))
}

/// `bd import <file>`; `dry_run` only reports what would change.
#[tauri::command]
pub async fn bd_import_jsonl(
    cwd: String,
    file: String,
    dry_run: bool,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<ImportOutcome> {
    require_absolute(&file, "import file")?;
    let path = PathBuf::from(&cwd);
    let mut args = vec!["import", file.as_str(), "--json"];
    if dry_run {
        args.push("--dry-run");
        let value = runner::run_bd_json(&args, &path).await?;
        return Ok(parse_import(&value));
    }
    let output = runner::run_bd_locked(&write_lock, &args, &path).await?;
    let parsed = expect_json(output, "import").map(|v| parse_import(&v));
    runner::settle_write(&path, parsed)
}

/// The report in the stdout of a failed doctor run, if there is one.
fn report_in(stdout: &str) -> Option<Value> {
    serde_json::from_str::<Value>(stdout)
        .ok()
        .filter(|value| data(value)["checks"].is_array())
}

/// A doctor report. bd exits nonzero when a check fails but still
/// prints the full report on stdout; read it there and keep genuine
/// failures (no report) as errors.
async fn doctor_report(args: &[&str], cwd: &Path) -> BdResult<Option<Value>> {
    match runner::run_bd(args, cwd).await {
        Ok(runner::BdOutput::Json { value }) => Ok(Some(value)),
        Ok(runner::BdOutput::Text { .. }) => Ok(None),
        Err(BdError::NonZeroExit {
            code,
            stdout,
            stderr,
        }) => match report_in(&stdout) {
            Some(value) => Ok(Some(value)),
            None => Err(BdError::NonZeroExit {
                code,
                stdout,
                stderr,
            }),
        },
        Err(other) => Err(other),
    }
}

/// `bd doctor --json`, or its embedded-mode subset. Embedded
/// workspaces go straight to `--check=conventions`: there bd answers
/// the full run with an "unsupported" notice on stderr and nothing on
/// stdout. Any other answer without checks falls back the same way.
#[tauri::command]
pub async fn bd_doctor(cwd: String) -> BdResult<HealthReport> {
    let path = PathBuf::from(&cwd);
    if read_storage(&path).mode != StorageMode::Embedded {
        if let Some(value) = doctor_report(&["doctor", "--json"], &path).await? {
            if !is_unsupported(&value) {
                return Ok(HealthReport {
                    checks: parse_checks(&value),
                    limited: false,
                });
            }
        }
    }
    let reduced = doctor_report(&["doctor", "--check=conventions", "--json"], &path)
        .await?
        .ok_or_else(|| BdError::ParseError {
            message: "bd doctor --check=conventions: expected JSON".into(),
        })?;
    Ok(HealthReport {
        checks: parse_checks(&reduced),
        limited: true,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn backup_status_without_envelope_and_unset_times() {
        let unset = json!({"backup": {}, "dolt": {"configured": false}});
        assert_eq!(
            parse_backup_status(&unset),
            BackupStatus {
                configured: false,
                destination: None,
                last_sync: None
            }
        );
        let set = json!({"data": {"dolt": {
            "configured": true,
            "backup_url": "file:///tmp/b",
            "last_sync": "2026-12-23T08:28:55Z"
        }}});
        let status = parse_backup_status(&set);
        assert!(status.configured);
        assert_eq!(status.destination.as_deref(), Some("file:///tmp/b"));
        assert_eq!(status.last_sync.as_deref(), Some("2026-12-23T08:28:55Z"));
        let zero = json!({"dolt": {"configured": true, "last_sync": "0001-01-01T00:00:00Z"}});
        assert_eq!(parse_backup_status(&zero).last_sync, None);
    }

    #[test]
    fn import_counts() {
        let v = json!({"data": {"source": "/x", "created": 1, "unchanged": 25, "skipped": 0, "dry_run": true}});
        assert_eq!(
            parse_import(&v),
            ImportOutcome {
                created: 1,
                updated: 0,
                unchanged: 25,
                skipped: 0,
                memories: 0,
                dry_run: true
            }
        );
    }

    #[test]
    fn doctor_checks_and_embedded_fallback() {
        let unsupported = json!({"data": {"unsupported": true, "mode": "embedded"}});
        assert!(is_unsupported(&unsupported));
        let checks = json!({"data": {"checks": [
            {"name": "conventions.lint", "status": "warning", "message": "9 of 10", "fix": "bd lint"},
            {"name": "conventions.stale", "status": "ok", "message": "none"},
            {"status": "ok"}
        ]}});
        assert!(!is_unsupported(&checks));
        let parsed = parse_checks(&checks);
        assert_eq!(parsed.len(), 2, "checks without a name are dropped");
        assert_eq!(parsed[0].status, HealthStatus::Warning);
        assert_eq!(parsed[0].fix.as_deref(), Some("bd lint"));
        assert_eq!(parsed[1].status, HealthStatus::Ok);
        assert_eq!(parse_status("error"), HealthStatus::Error);
    }

    #[test]
    fn reads_the_report_of_a_failed_doctor_run() {
        let report = r#"{"data": {"checks": [{"name": "db", "status": "error", "message": "x"}], "overall_ok": false}}"#;
        let value = report_in(report).expect("report");
        assert_eq!(parse_checks(&value)[0].status, HealthStatus::Error);
        assert!(report_in("Error: no database").is_none());
        assert!(report_in(r#"{"error": "boom"}"#).is_none());
    }

    #[test]
    fn counts_memories_in_an_import() {
        let v = json!({"data": {"created": 0, "skipped": 0, "memories": 1, "dry_run": true}});
        assert_eq!(parse_import(&v).memories, 1);
    }

    #[test]
    fn paths_must_be_absolute() {
        assert!(require_absolute("/tmp/x.jsonl", "f").is_ok());
        assert!(require_absolute("x.jsonl", "f").is_err());
        assert!(require_absolute("", "f").is_err());
    }
}
