//! Agent audit log (Wave C, package 3): bd's optional sidecar
//! `.beads/interactions.jsonl` (`bd audit`, `audit.enabled`). Unlike
//! the issue history it names the actor of every entry: status,
//! assignee and priority changes (`field_change`), claims, and what
//! agents record themselves (`llm_call`, `tool_call`, `label`).
//!
//! Collier reads the file directly, newest entries last, and keeps at
//! most the last `limit` lines: it is append-only and can grow large.
//! Lines it cannot parse are skipped; long texts are cut.

use std::io::{BufRead, BufReader, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use specta::Type;

use crate::beads::{runner, BdError, BdResult};

/// One entry of `interactions.jsonl`, reduced to what the view shows.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AuditEntry {
    pub id: String,
    /// `field_change`, `claimed`, `llm_call`, `tool_call`, `label`, …
    pub kind: String,
    /// RFC 3339.
    pub created_at: String,
    pub actor: Option<String>,
    pub issue_id: Option<String>,
    /// `field_change`: which field, and its value before and after.
    pub field: Option<String>,
    pub old_value: Option<String>,
    pub new_value: Option<String>,
    pub model: Option<String>,
    pub tool_name: Option<String>,
    pub exit_code: Option<i32>,
    pub error: Option<String>,
    /// Prompt, response, or label text, cut to [`TEXT_LIMIT`] chars.
    pub text: Option<String>,
}

/// The log of a workspace.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AuditLog {
    /// `audit.enabled` is on in `.beads/config.yaml`.
    pub enabled: bool,
    /// Newest first.
    pub entries: Vec<AuditEntry>,
    /// More lines than `limit` were in the file.
    pub truncated: bool,
}

pub const TEXT_LIMIT: usize = 600;
/// Bytes read from the end of the file at most (about 8 MB).
const TAIL_BYTES: u64 = 8 * 1024 * 1024;

fn string(v: &Value, key: &str) -> Option<String> {
    match v.get(key)? {
        Value::String(s) if !s.is_empty() => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        _ => None,
    }
}

fn cut(text: String) -> String {
    if text.chars().count() <= TEXT_LIMIT {
        return text;
    }
    let mut out: String = text.chars().take(TEXT_LIMIT).collect();
    out.push('…');
    out
}

/// Parse one line; `None` for blank or broken lines.
pub fn parse_line(line: &str) -> Option<AuditEntry> {
    let v: Value = serde_json::from_str(line.trim()).ok()?;
    let extra = v.get("extra").cloned().unwrap_or(Value::Null);
    let text = string(&v, "response")
        .or_else(|| string(&v, "prompt"))
        .or_else(|| string(&v, "label"))
        .or_else(|| string(&extra, "reason"))
        .map(cut);
    Some(AuditEntry {
        id: string(&v, "id")?,
        kind: string(&v, "kind")?,
        created_at: string(&v, "created_at").unwrap_or_default(),
        actor: string(&v, "actor"),
        issue_id: string(&v, "issue_id"),
        field: string(&extra, "field"),
        old_value: string(&extra, "old_value"),
        new_value: string(&extra, "new_value"),
        model: string(&v, "model"),
        tool_name: string(&v, "tool_name"),
        exit_code: v
            .get("exit_code")
            .and_then(Value::as_i64)
            .and_then(|c| i32::try_from(c).ok()),
        error: string(&v, "error").map(cut),
        text,
    })
}

/// `audit.enabled: true` in `config.yaml` (a flat or nested key).
pub fn enabled_in(config: &str) -> bool {
    let mut in_audit = false;
    for line in config.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('#') {
            continue;
        }
        if let Some(value) = trimmed.strip_prefix("audit.enabled:") {
            return value.trim().trim_matches('"') == "true";
        }
        if !line.starts_with(' ') {
            in_audit = trimmed == "audit:";
            continue;
        }
        if in_audit {
            if let Some(value) = trimmed.strip_prefix("enabled:") {
                return value.trim().trim_matches('"') == "true";
            }
        }
    }
    false
}

/// Read the log of `repo`: the last `limit` entries, newest first,
/// optionally only those of `issue_id`.
pub fn read_log(repo: &Path, issue_id: Option<&str>, limit: usize) -> BdResult<AuditLog> {
    let beads = repo.join(".beads");
    let config = std::fs::read_to_string(beads.join("config.yaml")).unwrap_or_default();
    let enabled = enabled_in(&config);
    let path = beads.join("interactions.jsonl");
    let Ok(mut file) = std::fs::File::open(&path) else {
        return Ok(AuditLog {
            enabled,
            entries: Vec::new(),
            truncated: false,
        });
    };
    let io = |e: std::io::Error| BdError::IoError {
        message: format!("interactions.jsonl: {e}"),
    };
    let len = file.metadata().map_err(io)?.len();
    let skipped_head = len > TAIL_BYTES;
    if skipped_head {
        file.seek(SeekFrom::Start(len - TAIL_BYTES)).map_err(io)?;
    }
    let mut lines = BufReader::new(file).lines();
    if skipped_head {
        // The first line is cut in the middle.
        lines.next();
    }
    let mut entries: Vec<AuditEntry> = lines
        .map_while(Result::ok)
        .filter_map(|l| parse_line(&l))
        .filter(|e| issue_id.is_none_or(|id| e.issue_id.as_deref() == Some(id)))
        .collect();
    let truncated = skipped_head || entries.len() > limit;
    if entries.len() > limit {
        entries.drain(..entries.len() - limit);
    }
    entries.reverse();
    Ok(AuditLog {
        enabled,
        entries,
        truncated,
    })
}

/// The audit log of `cwd` (no bd call).
#[tauri::command]
pub async fn bd_audit_log(cwd: String, issue_id: Option<String>, limit: u32) -> BdResult<AuditLog> {
    let limit = limit.clamp(1, 5000) as usize;
    tokio::task::spawn_blocking(move || read_log(Path::new(&cwd), issue_id.as_deref(), limit))
        .await
        .map_err(|e| BdError::IoError {
            message: format!("audit log: {e}"),
        })?
}

/// Turn the sidecar on or off (`bd config set audit.enabled`).
#[tauri::command]
pub async fn bd_audit_enable(
    cwd: String,
    on: bool,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<()> {
    let value = if on { "true" } else { "false" };
    runner::run_bd_locked(
        &write_lock,
        &["config", "set", "audit.enabled", value],
        &PathBuf::from(&cwd),
    )
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOG: &str = r#"{"id":"int-1","kind":"field_change","created_at":"2027-01-01T08:57:40Z","actor":"agent-a","issue_id":"ws-1","extra":{"field":"status","new_value":"in_progress","old_value":"open"}}
not json
{"id":"int-2","kind":"llm_call","created_at":"2027-01-01T08:58:00Z","actor":"agent-a","issue_id":"ws-2","model":"claude","prompt":"hi","response":"hello"}
{"id":"int-3","kind":"tool_call","created_at":"2027-01-01T08:59:00Z","actor":"agent-b","issue_id":"ws-1","tool_name":"cargo test","exit_code":101,"error":"1 failed"}
"#;

    fn workspace(config: &str, log: &str) -> tempfile::TempDir {
        let dir = tempfile::tempdir().expect("tempdir");
        std::fs::create_dir_all(dir.path().join(".beads")).expect("mkdir");
        std::fs::write(dir.path().join(".beads/config.yaml"), config).expect("config");
        std::fs::write(dir.path().join(".beads/interactions.jsonl"), log).expect("log");
        dir
    }

    #[test]
    fn reads_newest_first_and_skips_broken_lines() {
        let ws = workspace("audit.enabled: true\n", LOG);
        let log = read_log(ws.path(), None, 100).expect("log");
        assert!(log.enabled && !log.truncated);
        let ids: Vec<_> = log.entries.iter().map(|e| e.id.as_str()).collect();
        assert_eq!(ids, vec!["int-3", "int-2", "int-1"]);
        let change = &log.entries[2];
        assert_eq!(change.field.as_deref(), Some("status"));
        assert_eq!(change.old_value.as_deref(), Some("open"));
        assert_eq!(change.new_value.as_deref(), Some("in_progress"));
        assert_eq!(log.entries[1].text.as_deref(), Some("hello"));
        assert_eq!(log.entries[0].exit_code, Some(101));
    }

    #[test]
    fn filters_by_issue_and_keeps_the_last_entries() {
        let ws = workspace("", LOG);
        let log = read_log(ws.path(), Some("ws-1"), 1).expect("log");
        assert!(!log.enabled);
        assert!(log.truncated);
        assert_eq!(log.entries.len(), 1);
        assert_eq!(log.entries[0].id, "int-3");
    }

    #[test]
    fn a_missing_file_is_an_empty_log() {
        let dir = tempfile::tempdir().expect("tempdir");
        let log = read_log(dir.path(), None, 10).expect("log");
        assert!(log.entries.is_empty() && !log.enabled);
    }

    #[test]
    fn reads_the_flag_flat_or_nested() {
        assert!(enabled_in("audit.enabled: true"));
        assert!(enabled_in("x: 1\naudit:\n  enabled: true\n"));
        assert!(!enabled_in("audit:\n  enabled: false\n"));
        assert!(!enabled_in("# audit.enabled: true\n"));
    }

    #[test]
    fn long_texts_are_cut() {
        let long = "x".repeat(TEXT_LIMIT + 50);
        let line = format!(r#"{{"id":"i","kind":"llm_call","response":"{long}"}}"#);
        let entry = parse_line(&line).expect("entry");
        assert_eq!(entry.text.expect("text").chars().count(), TEXT_LIMIT + 1);
    }
}
