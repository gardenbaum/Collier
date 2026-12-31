//! `bd swarm list --json` / `bd swarm status <id> --json` — read-only
//! swarm surface.
//!
//! A swarm is a molecule (`mol_type=swarm`) linked to an epic; its
//! state is computed by bd from the epic's children and their
//! dependency DAG: completed, active (in progress), ready (all
//! blockers inside the epic closed) and blocked. The swarm view lists
//! every swarm and shows the computed status of the selected one.
//! Creating swarms stays in the CLI.

use std::path::Path;

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::beads::{runner, BdResult};

/// One swarm molecule from `bd swarm list --json`.
///
/// bd 1.3.4 shape (inside `{ "data": { "swarms": [...] } }`):
/// ```json
/// { "id": "bd-gty", "title": "Swarm: Auth epic", "status": "open",
///   "epic_id": "bd-qmf", "epic_title": "Auth epic",
///   "coordinator": "", "total_issues": 3, "completed_issues": 1,
///   "active_issues": 1, "progress_percent": 33.3 }
/// ```
/// `coordinator` is the empty string when none was given; it maps to
/// `None`. `progress_percent` is dropped: it is `completed / total`,
/// which the UI derives from the counts (an `f64` would also cross the
/// bridge as `number | null`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SwarmSummary {
    /// Swarm molecule id.
    pub id: String,
    pub title: String,
    /// Status of the swarm molecule itself (`open`, `closed`, …).
    pub status: String,
    pub epic_id: String,
    pub epic_title: String,
    /// Coordinator address; null when the swarm has none.
    pub coordinator: Option<String>,
    pub total_issues: u32,
    pub completed_issues: u32,
    pub active_issues: u32,
}

/// One child issue in a [`SwarmStatus`] group.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SwarmIssue {
    pub id: String,
    pub title: String,
    /// Set for active issues that have an assignee.
    pub assignee: Option<String>,
    /// Set for completed issues (`YYYY-MM-DD HH:MM`, local time).
    pub closed_at: Option<String>,
    /// Ids of the open issues a blocked issue waits on.
    pub blocked_by: Vec<String>,
}

/// Computed status of one swarm from `bd swarm status <id> --json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SwarmStatus {
    pub epic_id: String,
    pub epic_title: String,
    pub total_issues: u32,
    pub completed: Vec<SwarmIssue>,
    pub active: Vec<SwarmIssue>,
    pub ready: Vec<SwarmIssue>,
    pub blocked: Vec<SwarmIssue>,
}

/// `data` of the `bd swarm list --json` envelope. Go encodes an empty
/// slice as `null`, hence the `Option`.
#[derive(Debug, Deserialize)]
struct RawSwarmList {
    swarms: Option<Vec<RawSwarm>>,
}

#[derive(Debug, Deserialize)]
struct RawSwarm {
    id: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    status: String,
    #[serde(default)]
    epic_id: String,
    #[serde(default)]
    epic_title: String,
    #[serde(default)]
    coordinator: String,
    #[serde(default)]
    total_issues: u32,
    #[serde(default)]
    completed_issues: u32,
    #[serde(default)]
    active_issues: u32,
}

#[derive(Debug, Deserialize)]
struct RawSwarmStatus {
    epic_id: String,
    #[serde(default)]
    epic_title: String,
    #[serde(default)]
    total_issues: u32,
    // bd emits `[]` for empty groups today; `null` is accepted too so
    // an omitted group never fails the whole status.
    #[serde(default)]
    completed: Option<Vec<RawSwarmIssue>>,
    #[serde(default)]
    active: Option<Vec<RawSwarmIssue>>,
    #[serde(default)]
    ready: Option<Vec<RawSwarmIssue>>,
    #[serde(default)]
    blocked: Option<Vec<RawSwarmIssue>>,
}

#[derive(Debug, Deserialize)]
struct RawSwarmIssue {
    id: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    assignee: Option<String>,
    #[serde(default)]
    closed_at: Option<String>,
    #[serde(default)]
    blocked_by: Option<Vec<String>>,
}

/// Run `bd swarm list --json` in `cwd`. The runner sets
/// `BD_JSON_ENVELOPE=1`, so the list arrives as
/// `{ "data": { "swarms": [...] } }`.
#[tauri::command]
pub async fn bd_swarm_list(cwd: String) -> BdResult<Vec<SwarmSummary>> {
    let raw: RawSwarmList =
        runner::run_bd_envelope(&["swarm", "list", "--json"], Path::new(&cwd)).await?;
    Ok(swarm_list_from_raw(raw))
}

/// Run `bd swarm status <id> --json` in `cwd`. `id` is a swarm
/// molecule id or an epic id; bd resolves either.
#[tauri::command]
pub async fn bd_swarm_status(cwd: String, id: String) -> BdResult<SwarmStatus> {
    let raw: RawSwarmStatus =
        runner::run_bd_envelope(&["swarm", "status", &id, "--json"], Path::new(&cwd)).await?;
    Ok(swarm_status_from_raw(raw))
}

fn swarm_list_from_raw(raw: RawSwarmList) -> Vec<SwarmSummary> {
    raw.swarms
        .unwrap_or_default()
        .into_iter()
        .map(|s| SwarmSummary {
            coordinator: (!s.coordinator.is_empty()).then_some(s.coordinator),
            id: s.id,
            title: s.title,
            status: s.status,
            epic_id: s.epic_id,
            epic_title: s.epic_title,
            total_issues: s.total_issues,
            completed_issues: s.completed_issues,
            active_issues: s.active_issues,
        })
        .collect()
}

fn swarm_status_from_raw(raw: RawSwarmStatus) -> SwarmStatus {
    let group = |issues: Option<Vec<RawSwarmIssue>>| -> Vec<SwarmIssue> {
        issues
            .unwrap_or_default()
            .into_iter()
            .map(|i| SwarmIssue {
                id: i.id,
                title: i.title,
                assignee: i.assignee.filter(|a| !a.is_empty()),
                closed_at: i.closed_at.filter(|c| !c.is_empty()),
                blocked_by: i.blocked_by.unwrap_or_default(),
            })
            .collect()
    };
    SwarmStatus {
        epic_id: raw.epic_id,
        epic_title: raw.epic_title,
        total_issues: raw.total_issues,
        completed: group(raw.completed),
        active: group(raw.active),
        ready: group(raw.ready),
        blocked: group(raw.blocked),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::beads::{envelope, BdError};
    use serde_json::json;

    fn parse_list(value: serde_json::Value) -> BdResult<Vec<SwarmSummary>> {
        envelope::extract(value).map(swarm_list_from_raw)
    }

    fn parse_status(value: serde_json::Value) -> BdResult<SwarmStatus> {
        envelope::extract(value).map(swarm_status_from_raw)
    }

    /// Captured from bd 1.3.4 (`BD_JSON_ENVELOPE=1 bd swarm list
    /// --json`, as the runner invokes it) after `bd swarm create` on two
    /// epics, one with a coordinator.
    #[test]
    fn parses_captured_swarm_list() {
        let value = json!({
            "data": { "swarms": [
                {
                    "active_issues": 1,
                    "completed_issues": 1,
                    "coordinator": "fixture/witness",
                    "epic_id": "fx-qmf",
                    "epic_title": "Auth epic",
                    "id": "fx-gty",
                    "progress_percent": 33.33333333333333,
                    "status": "open",
                    "title": "Swarm: Auth epic",
                    "total_issues": 3
                },
                {
                    "active_issues": 0,
                    "completed_issues": 0,
                    "coordinator": "",
                    "epic_id": "fx-d88",
                    "epic_title": "Perf epic",
                    "id": "fx-gl4",
                    "progress_percent": 0,
                    "status": "open",
                    "title": "Swarm: Perf epic",
                    "total_issues": 2
                }
            ] },
            "schema_version": 1
        });
        let swarms = parse_list(value).expect("parses");
        assert_eq!(swarms.len(), 2);
        assert_eq!(swarms[0].id, "fx-gty");
        assert_eq!(swarms[0].epic_id, "fx-qmf");
        assert_eq!(swarms[0].coordinator.as_deref(), Some("fixture/witness"));
        assert_eq!(swarms[0].total_issues, 3);
        assert_eq!(swarms[0].completed_issues, 1);
        assert_eq!(swarms[0].active_issues, 1);
        assert_eq!(swarms[1].coordinator, None);
        assert_eq!(swarms[1].completed_issues, 0);
    }

    #[test]
    fn empty_and_null_swarm_lists_are_empty() {
        for swarms in [json!([]), json!(null)] {
            let value = json!({ "data": { "swarms": swarms }, "schema_version": 1 });
            assert!(parse_list(value).expect("parses").is_empty());
        }
    }

    /// Without the envelope (bd run without `BD_JSON_ENVELOPE`) the
    /// list must fail loudly instead of rendering as "no swarms".
    #[test]
    fn bare_swarm_list_is_parse_error() {
        let value = json!({ "schema_version": 1, "swarms": [] });
        assert!(matches!(parse_list(value), Err(BdError::ParseError { .. })));
    }

    /// Captured from bd 1.3.4 (`BD_JSON_ENVELOPE=1 bd swarm status
    /// <swarm-id> --json`), merged across two epics so every group and
    /// optional field is present.
    #[test]
    fn parses_captured_swarm_status() {
        let value = json!({ "data": {
            "active": [
                { "assignee": "alice", "id": "fx-qmf.2", "title": "OAuth setup" }
            ],
            "active_count": 1,
            "blocked": [
                { "blocked_by": ["fx-d88.2"], "id": "fx-d88.1", "title": "Profile cache" }
            ],
            "blocked_count": 1,
            "completed": [
                { "closed_at": "2026-12-10 20:04", "id": "fx-qmf.1", "title": "Login form" }
            ],
            "epic_id": "fx-qmf",
            "epic_title": "Auth epic",
            "progress_percent": 33.33333333333333,
            "ready": [
                { "id": "fx-qmf.3", "title": "Password reset" }
            ],
            "ready_count": 1,
            "total_issues": 3
        }, "schema_version": 1 });
        let status = parse_status(value).expect("parses");
        assert_eq!(status.epic_id, "fx-qmf");
        assert_eq!(status.total_issues, 3);
        assert_eq!(status.active[0].assignee.as_deref(), Some("alice"));
        assert_eq!(
            status.completed[0].closed_at.as_deref(),
            Some("2026-12-10 20:04")
        );
        assert_eq!(status.blocked[0].blocked_by, vec!["fx-d88.2".to_string()]);
        assert_eq!(status.ready[0].id, "fx-qmf.3");
        assert_eq!(status.ready[0].assignee, None);
        assert!(status.ready[0].blocked_by.is_empty());
    }

    #[test]
    fn null_groups_are_empty() {
        let status = parse_status(json!({ "data": {
            "epic_id": "fx-e",
            "epic_title": "E",
            "total_issues": 0,
            "completed": null,
            "active": null
        } }))
        .expect("parses");
        assert!(status.completed.is_empty());
        assert!(status.active.is_empty());
        assert!(status.ready.is_empty());
        assert!(status.blocked.is_empty());
    }
}
