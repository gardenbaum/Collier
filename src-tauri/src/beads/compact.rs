//! Compacting a workspace (wave «Collier verbindet», package 5).
//!
//! - History: `bd compact --days N` squashes the Dolt commits older
//!   than N days into one and keeps the recent ones. The issues stay as
//!   they are; only the per-commit history before the cutoff is gone
//!   (the History tab and «Since last visit» can't reach behind it).
//!   Collier always previews first (`--dry-run`) and refuses to run
//!   without a configured backup, which it syncs right before: the
//!   backup keeps the full history.
//! - Old closed issues: `bd admin compact --analyze` lists the issues
//!   bd would summarize (closed for 30 days or more). bd 1.4.2 applies
//!   a summary only in server mode, so Collier lists the candidates and
//!   leaves summarizing to the terminal.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use specta::Type;

use crate::beads::{runner, BdError, BdResult};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CompactPreview {
    /// `YYYY-MM-DD`: commits before it are squashed.
    pub cutoff_date: String,
    pub old_commits: u32,
    pub recent_commits: u32,
    pub total_commits: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CompactOutcome {
    pub commits_before: u32,
    pub commits_after: u32,
    /// Bytes the Dolt GC reclaimed.
    pub freed_bytes: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CompactCandidate {
    pub id: String,
    pub title: String,
    pub size_bytes: u32,
    pub age_days: u32,
}

/// bd answers `compact --force` without the envelope even in envelope
/// mode; accept both shapes.
fn data(value: &Value) -> &Value {
    value.get("data").unwrap_or(value)
}

fn count(value: &Value, key: &str) -> u32 {
    value[key]
        .as_u64()
        .and_then(|n| u32::try_from(n).ok())
        .unwrap_or(0)
}

fn json(output: runner::BdOutput, what: &str) -> BdResult<Value> {
    match output {
        runner::BdOutput::Json { value } => Ok(value),
        runner::BdOutput::Text { value } => Err(BdError::ParseError {
            message: format!("{what}: expected JSON, got {value}"),
        }),
    }
}

fn parse_preview(value: &Value) -> CompactPreview {
    let d = data(value);
    CompactPreview {
        cutoff_date: d["cutoff_date"].as_str().unwrap_or_default().to_owned(),
        old_commits: count(d, "old_commits"),
        recent_commits: count(d, "recent_commits"),
        total_commits: count(d, "total_commits"),
    }
}

fn parse_outcome(value: &Value) -> BdResult<CompactOutcome> {
    let d = data(value);
    if d["success"].as_bool() != Some(true) {
        return Err(BdError::ParseError {
            message: format!("bd compact did not report success: {value}"),
        });
    }
    Ok(CompactOutcome {
        commits_before: count(d, "commits_before"),
        commits_after: count(d, "commits_after"),
        freed_bytes: d["freed_bytes"].as_f64().unwrap_or(0.0),
    })
}

fn parse_candidates(value: &Value) -> Vec<CompactCandidate> {
    data(value)["candidates"]
        .as_array()
        .map(|rows| {
            rows.iter()
                .filter(|r| r["compacted"].as_bool() != Some(true))
                .filter_map(|r| {
                    Some(CompactCandidate {
                        id: r["id"].as_str()?.to_owned(),
                        title: r["title"].as_str().unwrap_or_default().to_owned(),
                        size_bytes: count(r, "size_bytes"),
                        age_days: count(r, "age_days"),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn days_arg(days: u32) -> BdResult<String> {
    if !(1..=3650).contains(&days) {
        return Err(BdError::InvalidInput {
            message: format!("days must be between 1 and 3650, got {days}"),
        });
    }
    Ok(days.to_string())
}

/// `bd compact --days N --dry-run`: what a compaction would squash.
#[tauri::command]
pub async fn bd_compact_preview(cwd: String, days: u32) -> BdResult<CompactPreview> {
    let days = days_arg(days)?;
    let value = runner::run_bd_json(
        &["compact", "--days", &days, "--dry-run", "--json"],
        Path::new(&cwd),
    )
    .await?;
    Ok(parse_preview(&value))
}

/// Syncs the configured backup, then `bd compact --days N --force`.
/// Refuses without a backup: the squashed history is only kept there.
#[tauri::command]
pub async fn bd_compact_history(
    cwd: String,
    days: u32,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<CompactOutcome> {
    let days = days_arg(days)?;
    let path = PathBuf::from(&cwd);
    let status = runner::run_bd_json(&["backup", "status", "--json"], &path).await?;
    if data(&status)["dolt"]["configured"].as_bool() != Some(true) {
        return Err(BdError::InvalidInput {
            message: "set up a backup first: it keeps the history that compacting removes".into(),
        });
    }
    runner::run_bd_locked(&write_lock, &["backup", "sync", "--json"], &path).await?;
    let output = runner::run_bd_locked(
        &write_lock,
        &["compact", "--days", &days, "--force", "--json"],
        &path,
    )
    .await?;
    let parsed = json(output, "bd compact").and_then(|v| parse_outcome(&v));
    runner::settle_write(&path, parsed)
}

/// `bd admin compact --analyze`: closed issues bd would summarize.
#[tauri::command]
pub async fn bd_compact_candidates(cwd: String) -> BdResult<Vec<CompactCandidate>> {
    let value = runner::run_bd_json(
        &["admin", "compact", "--analyze", "--json"],
        Path::new(&cwd),
    )
    .await?;
    Ok(parse_candidates(&value))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn preview_reads_the_envelope() {
        let value = json!({"data": {"cutoff_date": "2026-09-25", "dry_run": true,
            "old_commits": 120, "recent_commits": 20, "total_commits": 140}});
        assert_eq!(
            parse_preview(&value),
            CompactPreview {
                cutoff_date: "2026-09-25".into(),
                old_commits: 120,
                recent_commits: 20,
                total_commits: 140,
            }
        );
    }

    #[test]
    fn outcome_reads_the_flat_answer_and_needs_success() {
        let value = json!({"commits_after": 1, "commits_before": 85,
            "freed_bytes": 2_339_754, "success": true});
        let outcome = parse_outcome(&value).expect("parses");
        assert_eq!(outcome.commits_before, 85);
        assert_eq!(outcome.commits_after, 1);
        assert!((outcome.freed_bytes - 2_339_754.0).abs() < 1.0);
        assert!(parse_outcome(&json!({"success": false})).is_err());
    }

    #[test]
    fn candidates_skip_compacted_and_nameless() {
        let value = json!({"data": {"candidates": [
            {"id": "c-1", "title": "Old", "size_bytes": 137, "age_days": 113, "compacted": false},
            {"id": "c-2", "title": "Done", "compacted": true},
            {"title": "no id"}
        ]}});
        let rows = parse_candidates(&value);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].id, "c-1");
        assert_eq!(rows[0].age_days, 113);
        assert!(parse_candidates(&json!({"data": {"candidates": null}})).is_empty());
    }

    #[test]
    fn days_are_bounded() {
        assert!(days_arg(0).is_err());
        assert!(days_arg(4000).is_err());
        assert_eq!(days_arg(90).ok().as_deref(), Some("90"));
    }

    #[test]
    fn text_answers_are_parse_errors() {
        let text = runner::BdOutput::Text { value: "hi".into() };
        assert!(json(text, "bd compact").is_err());
    }
}
