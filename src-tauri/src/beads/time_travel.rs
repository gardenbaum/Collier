//! Looking back (wave «Collier verbindet», package 3).
//!
//! - Per issue: `bd history <id>` returns the issue as it stood at
//!   every Dolt commit that touched it. Collier compares neighbouring
//!   snapshots and reports which fields changed, so the History tab can
//!   say «Priority P2 → P0» and offer to bring an old value back.
//!   Commits that changed none of the compared fields (a comment, a
//!   provenance link) are left out; the creation is always kept.
//! - Per workspace: `bd diff <commit> HEAD` lists the issues that
//!   changed since a commit. Collier remembers the newest commit when
//!   the user last looked («since your last visit»). bd has no
//!   «HEAD» query in embedded mode, so the newest commit is read from
//!   the history of the most recently updated issue: it is never newer
//!   than HEAD, so the diff can only show a little more, never less.
//!
//! `bd versions` (versioned history) was the other candidate: it is
//! opt-in, records only beads created after it was switched on, and
//! bd warns about mixed writers on a shared store. `bd history` works
//! on every workspace as is.

use crate::beads::{runner, BdError, BdResult};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use specta::Type;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum HistoryField {
    Title,
    Description,
    Status,
    Priority,
    IssueType,
    Assignee,
}

const FIELDS: [(HistoryField, &str); 6] = [
    (HistoryField::Title, "title"),
    (HistoryField::Status, "status"),
    (HistoryField::Priority, "priority"),
    (HistoryField::IssueType, "issue_type"),
    (HistoryField::Assignee, "assignee"),
    (HistoryField::Description, "description"),
];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FieldChange {
    pub field: HistoryField,
    /// Raw values as bd stores them (priority as `"2"`); `None` = unset.
    pub old: Option<String>,
    pub new: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HistoryStep {
    /// Dolt commit hash.
    pub commit: String,
    /// RFC 3339.
    pub at: String,
    pub committer: Option<String>,
    /// The first snapshot: the issue was created here.
    pub created: bool,
    pub changes: Vec<FieldChange>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum DiffKind {
    Added,
    Removed,
    Modified,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct IssueDiff {
    pub issue_id: String,
    pub kind: DiffKind,
    /// The newest title known (new, else old).
    pub title: Option<String>,
    /// Title, status and priority changes; bd's diff carries no more.
    pub changes: Vec<FieldChange>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ChangesSince {
    /// The newest commit now: the next bookmark.
    pub head: Option<String>,
    pub head_at: Option<String>,
    pub changes: Vec<IssueDiff>,
}

/// A snapshot field as text: strings as is, numbers as digits,
/// empty and null as unset.
fn text(value: &Value) -> Option<String> {
    match value {
        Value::String(s) if !s.is_empty() => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        _ => None,
    }
}

fn field_changes(
    older: &Value,
    newer: &Value,
    fields: &[(HistoryField, &str)],
) -> Vec<FieldChange> {
    fields
        .iter()
        .filter_map(|(field, key)| {
            let old = text(&older[*key]);
            let new = text(&newer[*key]);
            (old != new).then_some(FieldChange {
                field: *field,
                old,
                new,
            })
        })
        .collect()
}

/// `bd history --json` (newest first) → steps, newest first, with the
/// changes against the next older snapshot.
fn steps_from_history(value: &Value) -> Vec<HistoryStep> {
    let entries = value
        .get("data")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut steps = Vec::new();
    for (index, entry) in entries.iter().enumerate() {
        let Some(commit) = entry["CommitHash"].as_str() else {
            continue;
        };
        let snapshot = &entry["Issue"];
        let older = entries.get(index + 1).map(|e| &e["Issue"]);
        let changes = older.map_or_else(Vec::new, |o| field_changes(o, snapshot, &FIELDS));
        let created = older.is_none();
        if !created && changes.is_empty() {
            continue;
        }
        steps.push(HistoryStep {
            commit: commit.to_owned(),
            at: entry["CommitDate"].as_str().unwrap_or_default().to_owned(),
            committer: text(&entry["Committer"]),
            created,
            changes,
        });
    }
    steps
}

fn require_id(id: &str) -> BdResult<()> {
    if id.is_empty() || id.starts_with('-') {
        return Err(BdError::InvalidInput {
            message: format!("invalid issue id: {id:?}"),
        });
    }
    Ok(())
}

/// Dolt commit hashes are base32 (`0-9a-v`), 32 characters.
fn is_commit(hash: &str) -> bool {
    hash.len() == 32 && hash.chars().all(|c| matches!(c, '0'..='9' | 'a'..='v'))
}

/// The issue's changes per commit, newest first.
#[tauri::command]
pub async fn bd_history_steps(cwd: String, id: String) -> BdResult<Vec<HistoryStep>> {
    require_id(&id)?;
    let value = runner::run_bd_json(&["history", &id, "--json"], &PathBuf::from(cwd)).await?;
    if value.get("data").is_some_and(Value::is_null) {
        return Err(BdError::NotFound { id });
    }
    Ok(steps_from_history(&value))
}

/// The newest commit that touched an issue, and when.
async fn head(path: &Path) -> BdResult<Option<(String, String)>> {
    let list = runner::run_bd_json(
        &[
            "list", "--all", "--sort", "updated", "--limit", "1", "--json",
        ],
        path,
    )
    .await?;
    let Some(id) = list
        .get("data")
        .and_then(Value::as_array)
        .and_then(|a| a.first())
        .and_then(|i| i["id"].as_str())
        .map(str::to_owned)
    else {
        return Ok(None);
    };
    let history = runner::run_bd_json(&["history", &id, "--limit", "1", "--json"], path).await?;
    let newest = history
        .get("data")
        .and_then(Value::as_array)
        .and_then(|a| a.first())
        .cloned();
    Ok(newest.and_then(|entry| {
        Some((
            entry["CommitHash"].as_str()?.to_owned(),
            entry["CommitDate"].as_str().unwrap_or_default().to_owned(),
        ))
    }))
}

const DIFF_FIELDS: [(HistoryField, &str); 3] = [
    (HistoryField::Title, "title"),
    (HistoryField::Status, "status"),
    (HistoryField::Priority, "priority"),
];

fn parse_diff(value: &Value) -> Vec<IssueDiff> {
    let rows = value
        .get("data")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    rows.iter()
        .filter_map(|row| {
            let kind = match row["DiffType"].as_str()? {
                "added" => DiffKind::Added,
                "removed" => DiffKind::Removed,
                _ => DiffKind::Modified,
            };
            let old = &row["OldValue"];
            let new = &row["NewValue"];
            let changes = if kind == DiffKind::Modified {
                field_changes(old, new, &DIFF_FIELDS)
            } else {
                Vec::new()
            };
            Some(IssueDiff {
                issue_id: row["IssueID"].as_str()?.to_owned(),
                kind,
                title: text(&new["title"]).or_else(|| text(&old["title"])),
                changes,
            })
        })
        .collect()
}

/// What changed since `since` (a commit from an earlier call). Without
/// `since`, only reports the newest commit, to start the bookmark.
#[tauri::command]
pub async fn bd_changes_since(cwd: String, since: Option<String>) -> BdResult<ChangesSince> {
    let path = PathBuf::from(cwd);
    let newest = head(&path).await?;
    let (head, head_at) = newest.map_or((None, None), |(h, a)| (Some(h), Some(a)));
    let Some(since) = since.filter(|s| head.as_deref() != Some(s.as_str())) else {
        return Ok(ChangesSince {
            head,
            head_at,
            changes: Vec::new(),
        });
    };
    if !is_commit(&since) {
        return Err(BdError::InvalidInput {
            message: format!("not a Dolt commit: {since:?}"),
        });
    }
    let changes = match runner::run_bd(&["diff", &since, "HEAD", "--json"], &path).await? {
        runner::BdOutput::Json { value } => parse_diff(&value),
        // «No changes between …» is plain text.
        runner::BdOutput::Text { .. } => Vec::new(),
    };
    Ok(ChangesSince {
        head,
        head_at,
        changes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn snapshot(title: &str, priority: u8, assignee: Option<&str>) -> Value {
        json!({"id": "c-1", "title": title, "status": "open", "priority": priority,
               "issue_type": "task", "assignee": assignee, "description": "d"})
    }

    #[test]
    fn steps_report_field_changes_newest_first() {
        let value = json!({"data": [
            {"CommitHash": "c3", "Committer": "root", "CommitDate": "2026-12-24T08:21:38Z",
             "Issue": snapshot("Login", 0, Some("fabian"))},
            {"CommitHash": "c2", "Committer": "root", "CommitDate": "2026-12-24T08:07:22Z",
             "Issue": snapshot("Login", 2, None)},
            {"CommitHash": "c1", "Committer": "beads", "CommitDate": "2026-12-24T07:45:04Z",
             "Issue": snapshot("Logn", 2, None)}
        ]});
        let steps = steps_from_history(&value);
        assert_eq!(steps.len(), 3);
        assert_eq!(steps[0].commit, "c3");
        assert_eq!(
            steps[0].changes,
            vec![
                FieldChange {
                    field: HistoryField::Priority,
                    old: Some("2".into()),
                    new: Some("0".into())
                },
                FieldChange {
                    field: HistoryField::Assignee,
                    old: None,
                    new: Some("fabian".into())
                },
            ]
        );
        assert_eq!(steps[1].changes[0].field, HistoryField::Title);
        assert!(steps[2].created);
        assert!(steps[2].changes.is_empty());
    }

    #[test]
    fn commits_without_field_changes_are_left_out() {
        let value = json!({"data": [
            {"CommitHash": "c2", "Committer": "root", "CommitDate": "x", "Issue": snapshot("A", 1, None)},
            {"CommitHash": "c1", "Committer": "root", "CommitDate": "y", "Issue": snapshot("A", 1, None)}
        ]});
        let steps = steps_from_history(&value);
        assert_eq!(steps.len(), 1);
        assert!(steps[0].created);
    }

    #[test]
    fn reads_bd_diff() {
        let value = json!({"data": [
            {"IssueID": "c-1", "DiffType": "modified",
             "OldValue": {"title": "A", "status": "open", "priority": 2},
             "NewValue": {"title": "A", "status": "closed", "priority": 2}},
            {"IssueID": "c-2", "DiffType": "added", "OldValue": null,
             "NewValue": {"title": "New", "status": "open", "priority": 1}},
            {"IssueID": "c-3", "DiffType": "removed",
             "OldValue": {"title": "Gone"}, "NewValue": null}
        ]});
        let diff = parse_diff(&value);
        assert_eq!(diff.len(), 3);
        assert_eq!(diff[0].kind, DiffKind::Modified);
        assert_eq!(
            diff[0].changes,
            vec![FieldChange {
                field: HistoryField::Status,
                old: Some("open".into()),
                new: Some("closed".into())
            }]
        );
        assert_eq!(diff[1].kind, DiffKind::Added);
        assert_eq!(diff[1].title.as_deref(), Some("New"));
        assert_eq!(diff[2].kind, DiffKind::Removed);
        assert_eq!(diff[2].title.as_deref(), Some("Gone"));
    }

    #[test]
    fn validates_commits_and_ids() {
        assert!(is_commit("t0oouslu0o57pcm932nfmcir4g6jljs7"));
        assert!(!is_commit("HEAD"));
        assert!(!is_commit("--all"));
        assert!(!is_commit("t0oouslu0o57pcm932nfmcir4g6jljsz"));
        assert!(require_id("c-1").is_ok());
        assert!(require_id("-x").is_err());
    }
}
