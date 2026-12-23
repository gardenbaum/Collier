//! bd's events journal (wave «Sicherheitsnetz und Vorlagen», package
//! 2): what changed in a workspace across Collier sessions, and who
//! changed it.
//!
//! The journal is opt-in (`events-journal: true` in .beads/config.yaml)
//! and per replica: it records the mutations made on this clone, not
//! the ones a pull brings in (`bd events --help`). `bd events tail`
//! prints JSON lines, oldest first; Collier keeps the newest
//! [`MAX_ENTRIES`].

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use specta::Type;

use crate::beads::{runner, BdResult};

/// Entries handed to the UI; older ones stay in the journal.
pub const MAX_ENTRIES: usize = 500;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct JournalEntry {
    pub seq: u32,
    /// RFC 3339 time of the mutation.
    pub at: String,
    /// bd's operation: create, update, close, reopen, delete, claim,
    /// comment, dep_add, dep_remove, label_add, label_remove, …
    pub op: String,
    pub issue_id: String,
    pub title: String,
    pub actor: String,
    /// The issue's status after the change, when bd sends it.
    pub status: Option<String>,
    /// First line of the comment for `comment` entries.
    pub comment: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct JournalPage {
    pub enabled: bool,
    /// Newest first, at most [`MAX_ENTRIES`].
    pub entries: Vec<JournalEntry>,
}

fn text(value: &Value) -> Option<String> {
    value.as_str().filter(|s| !s.is_empty()).map(str::to_owned)
}

fn parse_entry(record: &Value) -> Option<JournalEntry> {
    let issue = &record["issue"];
    let issue_id = text(&record["issue_id"]).or_else(|| text(&issue["id"]))?;
    Some(JournalEntry {
        seq: u32::try_from(record["seq"].as_u64()?).ok()?,
        at: text(&record["ts"])?,
        op: text(&record["op"]).unwrap_or_else(|| "update".into()),
        title: text(&issue["title"]).unwrap_or_else(|| issue_id.clone()),
        issue_id,
        actor: text(&record["actor"]).unwrap_or_default(),
        status: text(&issue["status"]),
        comment: record["comment"]["text"]
            .as_str()
            .and_then(|t| t.lines().next())
            .filter(|l| !l.trim().is_empty())
            .map(str::to_owned),
    })
}

/// Records from `bd events tail` output: JSON lines, or one record
/// that the runner already parsed. Newest first, capped.
fn parse_tail(output: &runner::BdOutput) -> Vec<JournalEntry> {
    let mut entries: Vec<JournalEntry> = match output {
        runner::BdOutput::Json { value } => parse_entry(value).into_iter().collect(),
        runner::BdOutput::Text { value } => value
            .lines()
            .filter_map(|line| serde_json::from_str::<Value>(line.trim()).ok())
            .filter_map(|record| parse_entry(&record))
            .collect(),
    };
    entries.sort_by_key(|e| std::cmp::Reverse(e.seq));
    entries.truncate(MAX_ENTRIES);
    entries
}

fn journal_enabled(value: &Value) -> bool {
    let data = value.get("data").unwrap_or(value);
    matches!(
        data["value"].as_str().map(str::trim),
        Some("true" | "1" | "yes" | "on")
    )
}

async fn enabled(cwd: &Path) -> BdResult<bool> {
    let value = runner::run_bd_json(&["config", "get", "events-journal", "--json"], cwd).await?;
    Ok(journal_enabled(&value))
}

/// Whether the journal records, and its newest entries (also entries
/// written while it was on, when it is off now).
#[tauri::command]
pub async fn bd_journal(cwd: String) -> BdResult<JournalPage> {
    let path = PathBuf::from(&cwd);
    let enabled = enabled(&path).await?;
    let output = runner::run_bd_background(&["events", "tail"], &path).await?;
    Ok(JournalPage {
        enabled,
        entries: parse_tail(&output),
    })
}

/// `bd config set events-journal true`: bd records every mutation on
/// this clone from now on. Writes .beads/config.yaml.
#[tauri::command]
pub async fn bd_journal_enable(
    cwd: String,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<bool> {
    let path = PathBuf::from(&cwd);
    runner::run_bd_locked(
        &write_lock,
        &["config", "set", "events-journal", "true", "--json"],
        &path,
    )
    .await?;
    enabled(&path).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const LINES: &str = concat!(
        r#"{"seq":1,"ts":"2026-12-23T08:45:16Z","op":"update","issue_id":"fx-752","actor":"Claude","issue":{"id":"fx-752","title":"Refactor auth layer","status":"blocked"}}"#,
        "\n",
        r#"{"seq":2,"ts":"2026-12-23T08:45:16Z","op":"comment","issue_id":"fx-752","actor":"Claude","issue":{"id":"fx-752","title":"Refactor auth layer"},"comment":{"text":"first line\nsecond"}}"#,
        "\n",
        "note: not json\n",
        r#"{"seq":3,"ts":"2026-12-23T08:45:17Z","op":"delete","issue_id":"fx-244","actor":""}"#,
        "\n"
    );

    #[test]
    fn parses_json_lines_newest_first() {
        let entries = parse_tail(&runner::BdOutput::Text {
            value: LINES.into(),
        });
        assert_eq!(entries.len(), 3);
        assert_eq!(entries[0].seq, 3);
        assert_eq!(
            entries[0].title, "fx-244",
            "deleted issues fall back to the id"
        );
        assert_eq!(entries[1].comment.as_deref(), Some("first line"));
        assert_eq!(entries[2].status.as_deref(), Some("blocked"));
        assert_eq!(entries[2].actor, "Claude");
    }

    #[test]
    fn parses_a_single_record_and_caps_the_page() {
        let one = json!({"seq": 7, "ts": "2026-12-23T08:00:00Z", "op": "create", "issue_id": "a-1", "issue": {"title": "A"}});
        let entries = parse_tail(&runner::BdOutput::Json { value: one });
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].op, "create");

        let many: String = (1..=MAX_ENTRIES + 20)
            .map(|n| format!(r#"{{"seq":{n},"ts":"t","op":"update","issue_id":"a-{n}"}}"#))
            .collect::<Vec<_>>()
            .join("\n");
        let entries = parse_tail(&runner::BdOutput::Text { value: many });
        assert_eq!(entries.len(), MAX_ENTRIES);
        assert_eq!(entries[0].seq as usize, MAX_ENTRIES + 20);
    }

    #[test]
    fn reads_the_config_flag() {
        assert!(journal_enabled(&json!({"data": {"value": "true"}})));
        assert!(journal_enabled(&json!({"value": "1"})));
        assert!(!journal_enabled(&json!({"data": {"value": "false"}})));
        assert!(!journal_enabled(&json!({"data": {}})));
    }
}
