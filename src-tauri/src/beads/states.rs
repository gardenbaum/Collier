//! Operational state and wisps (wave «Collier verbindet», package 6).
//!
//! - State: `bd set-state <id> <dimension>=<value>` keeps one
//!   `dimension:value` label per dimension and records each change as
//!   a closed child issue of type `event`. Collier reads the current
//!   values (`bd state list`) and that history (`bd children`).
//! - Wisps: ephemeral issues (`bd create --ephemeral`, agent patrols,
//!   heartbeats) live in a table Dolt does not version and are hidden
//!   from `bd list`. Collier lists them (`--include-ephemeral`) and
//!   promotes one to a permanent issue on request (`bd promote`).

use crate::beads::{runner, BdError, BdResult};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use specta::Type;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StateValue {
    pub dimension: String,
    pub value: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StateChange {
    /// Id of the event issue.
    pub id: String,
    /// RFC 3339.
    pub at: String,
    pub actor: Option<String>,
    /// bd's wording, e.g. «Changed health from failing to healthy».
    pub summary: String,
    /// The `--reason`, when one was given.
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Wisp {
    pub id: String,
    pub title: String,
    pub issue_type: String,
    pub status: String,
    pub created_at: Option<String>,
    pub wisp_type: Option<String>,
}

fn data(value: &Value) -> &Value {
    value.get("data").unwrap_or(value)
}

fn text(value: &Value) -> Option<String> {
    value
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

fn parse_states(value: &Value) -> Vec<StateValue> {
    let mut states: Vec<StateValue> = data(value)["states"]
        .as_object()
        .map(|map| {
            map.iter()
                .filter_map(|(dimension, value)| {
                    Some(StateValue {
                        dimension: dimension.clone(),
                        value: value.as_str()?.to_owned(),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    states.sort_by(|a, b| a.dimension.cmp(&b.dimension));
    states
}

/// The event's description is bd's summary, then the reason on a
/// line of its own when there is one.
fn parse_history(value: &Value) -> Vec<StateChange> {
    let mut changes: Vec<StateChange> = data(value)
        .as_array()
        .map(|rows| {
            rows.iter()
                .filter(|r| r["issue_type"].as_str() == Some("event"))
                .filter_map(|r| {
                    let description = r["description"].as_str().unwrap_or_default();
                    let mut lines = description.lines().map(str::trim).filter(|l| !l.is_empty());
                    let summary = lines
                        .next()
                        .map(str::to_owned)
                        .or_else(|| text(&r["title"]))?;
                    let reason = lines
                        .map(|l| l.strip_prefix("Reason:").map_or(l, str::trim))
                        .collect::<Vec<_>>()
                        .join(" ");
                    Some(StateChange {
                        id: r["id"].as_str()?.to_owned(),
                        at: r["created_at"].as_str().unwrap_or_default().to_owned(),
                        actor: text(&r["created_by"]),
                        summary,
                        reason: (!reason.is_empty()).then_some(reason),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    changes.sort_by(|a, b| b.at.cmp(&a.at).then_with(|| b.id.cmp(&a.id)));
    changes
}

fn parse_wisps(value: &Value) -> Vec<Wisp> {
    data(value)
        .as_array()
        .map(|rows| {
            rows.iter()
                .filter(|r| r["ephemeral"].as_bool() == Some(true))
                .filter_map(|r| {
                    Some(Wisp {
                        id: r["id"].as_str()?.to_owned(),
                        title: r["title"].as_str().unwrap_or_default().to_owned(),
                        issue_type: r["issue_type"].as_str().unwrap_or("task").to_owned(),
                        status: r["status"].as_str().unwrap_or("open").to_owned(),
                        created_at: text(&r["created_at"]),
                        wisp_type: text(&r["wisp_type"]),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// A dimension or value bd stores in a `dimension:value` label: no
/// whitespace, `=` or `:`, at most 64 characters.
fn check_part(part: &str, what: &str) -> BdResult<()> {
    let ok = !part.is_empty()
        && part.chars().count() <= 64
        && !part
            .chars()
            .any(|c| c.is_whitespace() || c == '=' || c == ':');
    if ok {
        Ok(())
    } else {
        Err(BdError::InvalidInput {
            message: format!("{what} must be one word without = or : ({part:?})"),
        })
    }
}

fn check_id(id: &str) -> BdResult<()> {
    if id.is_empty() || id.starts_with('-') || id.contains(char::is_whitespace) {
        return Err(BdError::InvalidInput {
            message: format!("not an issue id: {id:?}"),
        });
    }
    Ok(())
}

/// `bd state list <id>`: the issue's current state values.
#[tauri::command]
pub async fn bd_state_list(cwd: String, id: String) -> BdResult<Vec<StateValue>> {
    check_id(&id)?;
    let value = runner::run_bd_json(&["state", "list", &id, "--json"], Path::new(&cwd)).await?;
    Ok(parse_states(&value))
}

/// The state changes recorded under the issue, newest first.
#[tauri::command]
pub async fn bd_state_history(cwd: String, id: String) -> BdResult<Vec<StateChange>> {
    check_id(&id)?;
    let value = runner::run_bd_json(&["children", &id, "--json"], Path::new(&cwd)).await?;
    Ok(parse_history(&value))
}

/// `bd set-state <id> <dimension>=<value> [--reason]`.
#[tauri::command]
pub async fn bd_set_state(
    cwd: String,
    id: String,
    dimension: String,
    value: String,
    reason: Option<String>,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<()> {
    check_id(&id)?;
    let dimension = dimension.trim();
    let value = value.trim();
    check_part(dimension, "dimension")?;
    check_part(value, "value")?;
    let pair = format!("{dimension}={value}");
    let reason = reason
        .map(|r| r.trim().to_owned())
        .filter(|r| !r.is_empty());
    let mut args = vec!["set-state", id.as_str(), pair.as_str()];
    if let Some(reason) = reason.as_deref() {
        args.extend(["--reason", reason]);
    }
    args.push("--json");
    let path = PathBuf::from(&cwd);
    runner::run_bd_locked(&write_lock, &args, &path).await?;
    Ok(())
}

/// Ephemeral issues (wisps), as `bd list --include-ephemeral` shows them.
#[tauri::command]
pub async fn bd_wisp_list(cwd: String) -> BdResult<Vec<Wisp>> {
    let value = runner::run_bd_json(
        &[
            "list",
            "--all",
            "--include-ephemeral",
            "--limit",
            "0",
            "--json",
        ],
        Path::new(&cwd),
    )
    .await?;
    Ok(parse_wisps(&value))
}

/// `bd promote <id> [--reason]`: the wisp becomes a permanent issue
/// under the same id.
#[tauri::command]
pub async fn bd_promote(
    cwd: String,
    id: String,
    reason: Option<String>,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<()> {
    check_id(&id)?;
    let reason = reason
        .map(|r| r.trim().to_owned())
        .filter(|r| !r.is_empty());
    let mut args = vec!["promote", id.as_str()];
    if let Some(reason) = reason.as_deref() {
        args.extend(["--reason", reason]);
    }
    args.push("--json");
    runner::run_bd_locked(&write_lock, &args, &PathBuf::from(&cwd)).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn states_are_sorted_by_dimension() {
        let value = json!({"data": {"issue_id": "c-1",
            "states": {"mode": "degraded", "health": "healthy", "odd": 3}}});
        assert_eq!(
            parse_states(&value),
            vec![
                StateValue {
                    dimension: "health".into(),
                    value: "healthy".into()
                },
                StateValue {
                    dimension: "mode".into(),
                    value: "degraded".into()
                },
            ]
        );
        assert!(parse_states(&json!({"data": {}})).is_empty());
    }

    #[test]
    fn history_keeps_events_newest_first_with_reasons() {
        let value = json!({"data": [
            {"id": "c-1.1", "issue_type": "event", "created_at": "2026-12-24T09:00:00Z",
             "created_by": "Claude", "title": "State change: health → failing",
             "description": "Changed health from (none) to failing\n\nReason: CI red"},
            {"id": "c-1.2", "issue_type": "event", "created_at": "2026-12-24T09:02:13Z",
             "created_by": "", "title": "State change: health → healthy",
             "description": ""},
            {"id": "c-2", "issue_type": "task", "created_at": "2026-12-24T09:05:00Z",
             "title": "A real child"}
        ]});
        let changes = parse_history(&value);
        assert_eq!(changes.len(), 2);
        assert_eq!(changes[0].id, "c-1.2");
        assert_eq!(changes[0].summary, "State change: health → healthy");
        assert_eq!(changes[0].actor, None);
        assert_eq!(changes[0].reason, None);
        assert_eq!(changes[1].reason.as_deref(), Some("CI red"));
        assert_eq!(changes[1].actor.as_deref(), Some("Claude"));
    }

    #[test]
    fn wisps_are_only_the_ephemeral_rows() {
        let value = json!({"data": [
            {"id": "w-1", "title": "Scratch", "issue_type": "task", "status": "open",
             "created_at": "2026-12-24T09:02:31Z", "ephemeral": true, "wisp_type": "patrol"},
            {"id": "c-1", "title": "Real", "issue_type": "task"},
            {"title": "nameless", "ephemeral": true}
        ]});
        let wisps = parse_wisps(&value);
        assert_eq!(wisps.len(), 1);
        assert_eq!(wisps[0].wisp_type.as_deref(), Some("patrol"));
    }

    #[test]
    fn parts_and_ids_are_checked() {
        assert!(check_part("health", "dimension").is_ok());
        assert!(check_part("", "dimension").is_err());
        assert!(check_part("a b", "dimension").is_err());
        assert!(check_part("a=b", "value").is_err());
        assert!(check_part("a:b", "value").is_err());
        assert!(check_part(&"x".repeat(65), "value").is_err());
        assert!(check_id("c-1").is_ok());
        assert!(check_id("--all").is_err());
        assert!(check_id("").is_err());
    }
}
