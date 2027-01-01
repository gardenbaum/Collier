//! Formula runs (Wave C, package 4): the molecules poured from a
//! formula (`bd mol pour`), how far each got, and which step an agent
//! works on. Read with `bd mol progress` (indexed counts, cheap also
//! for very large molecules), `bd mol current` (the steps with their
//! state) and `bd mol stale` (every step done, root still open).

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use specta::Type;

use crate::beads::{runner, BdResult};

/// Most runs read at once; molecules past it are left out.
pub const RUN_LIMIT: usize = 30;

/// One open molecule and its progress.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MolRun {
    pub id: String,
    pub title: String,
    pub total: u32,
    pub completed: u32,
    pub in_progress: u32,
    pub current_step_id: Option<String>,
    /// When the first and the last step closed (RFC 3339), for a rate.
    pub first_closed: Option<String>,
    pub last_closed: Option<String>,
    /// Every step is done but the root is still open.
    pub stale: bool,
}

/// Open formula runs of a workspace.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MolRuns {
    pub runs: Vec<MolRun>,
    /// More open molecules than [`RUN_LIMIT`].
    pub truncated: bool,
}

/// One step of a run.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MolStep {
    pub id: String,
    pub title: String,
    /// `done`, `current`, `ready`, `blocked` or `pending` (bd's words).
    pub state: String,
    pub assignee: Option<String>,
}

fn data(value: &Value) -> &Value {
    value.get("data").unwrap_or(value)
}

fn text(v: &Value, key: &str) -> Option<String> {
    v.get(key)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

fn count(v: &Value, key: &str) -> u32 {
    v.get(key)
        .and_then(Value::as_u64)
        .and_then(|n| u32::try_from(n).ok())
        .unwrap_or(0)
}

/// Ids and titles from `bd list --type molecule --json`.
pub fn parse_molecule_list(value: &Value) -> Vec<(String, String)> {
    data(value)
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|i| Some((text(i, "id")?, text(i, "title").unwrap_or_default())))
                .collect()
        })
        .unwrap_or_default()
}

/// Ids from `bd mol stale --json` (`stale_molecules` can be `null`).
pub fn parse_stale(value: &Value) -> Vec<String> {
    data(value)
        .get("stale_molecules")
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(|i| text(i, "id")).collect())
        .unwrap_or_default()
}

/// `bd mol progress <id> --json`.
pub fn parse_progress(id: &str, title: &str, value: &Value, stale: bool) -> MolRun {
    let v = data(value);
    MolRun {
        id: id.to_owned(),
        title: text(v, "molecule_title").unwrap_or_else(|| title.to_owned()),
        total: count(v, "total"),
        completed: count(v, "completed"),
        in_progress: count(v, "in_progress"),
        current_step_id: text(v, "current_step_id"),
        first_closed: text(v, "first_closed"),
        last_closed: text(v, "last_closed"),
        stale,
    }
}

fn rank(state: &str) -> u8 {
    match state {
        "done" => 0,
        "current" => 1,
        "ready" => 2,
        "blocked" => 3,
        _ => 4,
    }
}

/// Steps from `bd mol current <id> --json`, done first, then the
/// current, ready, blocked and pending ones.
pub fn parse_steps(value: &Value) -> Vec<MolStep> {
    let Some(first) = data(value).as_array().and_then(|a| a.first()) else {
        return Vec::new();
    };
    let mut steps: Vec<MolStep> = first
        .get("steps")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|s| {
                    let issue = s.get("issue")?;
                    Some(MolStep {
                        id: text(issue, "id")?,
                        title: text(issue, "title").unwrap_or_default(),
                        state: text(s, "status").unwrap_or_else(|| "pending".into()),
                        assignee: text(issue, "assignee"),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    steps.sort_by(|a, b| rank(&a.state).cmp(&rank(&b.state)).then(a.id.cmp(&b.id)));
    steps
}

async fn read_runs(path: &Path) -> BdResult<MolRuns> {
    let list = runner::run_bd_json(&["list", "--type", "molecule", "--json"], path).await?;
    let molecules = parse_molecule_list(&list);
    let stale = match runner::run_bd_json(&["mol", "stale", "--json"], path).await {
        Ok(value) => parse_stale(&value),
        Err(_) => Vec::new(),
    };
    let truncated = molecules.len() > RUN_LIMIT;
    let mut runs = Vec::new();
    for (id, title) in molecules.into_iter().take(RUN_LIMIT) {
        let progress = runner::run_bd_json(&["mol", "progress", &id, "--json"], path).await?;
        let is_stale = stale.contains(&id);
        runs.push(parse_progress(&id, &title, &progress, is_stale));
    }
    Ok(MolRuns { runs, truncated })
}

/// Open formula runs with their progress.
#[tauri::command]
pub async fn bd_mol_runs(cwd: String) -> BdResult<MolRuns> {
    read_runs(&PathBuf::from(cwd)).await
}

/// The steps of one run.
#[tauri::command]
pub async fn bd_mol_steps(cwd: String, id: String) -> BdResult<Vec<MolStep>> {
    let value = runner::run_bd_json(
        &["mol", "current", id.trim(), "--json"],
        &PathBuf::from(cwd),
    )
    .await?;
    Ok(parse_steps(&value))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_list_stale_and_progress() {
        let list = json!({"data": [{"id": "m-1", "title": "release"}, {"title": "no id"}]});
        assert_eq!(
            parse_molecule_list(&list),
            vec![("m-1".into(), "release".into())]
        );
        assert!(parse_stale(&json!({"data": {"stale_molecules": null}})).is_empty());
        assert_eq!(
            parse_stale(&json!({"data": {"stale_molecules": [{"id": "m-2"}]}})),
            vec!["m-2"]
        );
        let run = parse_progress(
            "m-1",
            "release",
            &json!({"data": {"completed": 1, "total": 3, "in_progress": 1,
                "current_step_id": "m-1.2", "first_closed": "2027-01-01T09:00:00Z"}}),
            false,
        );
        assert_eq!(run.total, 3);
        assert_eq!(run.completed, 1);
        assert_eq!(run.current_step_id.as_deref(), Some("m-1.2"));
        assert_eq!(run.first_closed.as_deref(), Some("2027-01-01T09:00:00Z"));
        assert!(run.last_closed.is_none());
    }

    #[test]
    fn orders_steps_by_state() {
        let value = json!({"data": [{"steps": [
            {"issue": {"id": "m-3", "title": "Ship"}, "status": "pending"},
            {"issue": {"id": "m-2", "title": "Test", "assignee": "ada"}, "status": "current"},
            {"issue": {"id": "m-1", "title": "Build"}, "status": "done"},
            {"status": "ready"}
        ]}]});
        let steps = parse_steps(&value);
        let ids: Vec<_> = steps.iter().map(|s| s.id.as_str()).collect();
        assert_eq!(ids, vec!["m-1", "m-2", "m-3"]);
        assert_eq!(steps[1].assignee.as_deref(), Some("ada"));
        assert!(parse_steps(&json!({"data": []})).is_empty());
    }
}
