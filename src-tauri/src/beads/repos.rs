//! More repositories in one view (wave 2027 A4): `bd repo` keeps a list
//! of other beads folders in `.beads/config.yaml` (`repos.additional`).
//! `bd repo sync` reads each one's `issues.jsonl` and imports its
//! issues, with their own prefix, into this workspace's database, so
//! one list shows the work of several repositories. `bd repo remove`
//! takes the imported issues out again; the other repository keeps
//! them. Not available on a connected workspace (needs a local DB).

use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use specta::Type;

use crate::beads::services::data;
use crate::beads::{runner, BdError, BdResult};

/// `repos` from `.beads/config.yaml`: this folder and the others.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RepoList {
    pub primary: String,
    pub additional: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RepoSyncOutcome {
    pub imported: u32,
    pub synced: u32,
    pub skipped: u32,
}

fn count(value: &Value, key: &str) -> u32 {
    value
        .get(key)
        .and_then(Value::as_u64)
        .and_then(|n| u32::try_from(n).ok())
        .unwrap_or(0)
}

fn parse_list(value: &Value) -> RepoList {
    RepoList {
        primary: value
            .get("primary")
            .and_then(Value::as_str)
            .unwrap_or(".")
            .to_owned(),
        additional: value
            .get("additional")
            .and_then(Value::as_array)
            .map(|list| {
                list.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default(),
    }
}

fn parse_sync(value: &Value) -> RepoSyncOutcome {
    RepoSyncOutcome {
        imported: count(value, "issues_imported"),
        synced: count(value, "repos_synced"),
        skipped: count(value, "repos_skipped"),
    }
}

fn need_path(path: &str) -> BdResult<&str> {
    let path = path.trim();
    if path.is_empty() || path.starts_with('-') {
        return Err(BdError::InvalidInput {
            message: format!("not a folder: {path}"),
        });
    }
    Ok(path)
}

#[tauri::command]
pub async fn bd_repos(cwd: String) -> BdResult<RepoList> {
    let output = runner::run_bd(&["repo", "list", "--json"], &PathBuf::from(cwd)).await?;
    Ok(parse_list(&data(output)))
}

#[tauri::command]
pub async fn bd_repo_add(
    cwd: String,
    path: String,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<()> {
    let path = need_path(&path)?;
    runner::run_bd_locked(
        &write_lock,
        &["repo", "add", path, "--json"],
        &PathBuf::from(cwd),
    )
    .await?;
    Ok(())
}

/// Mutations go through the workspace write lock, like every other
/// write, so an import cannot race an edit.
/// Removes the repository and the issues imported from it; returns how
/// many issues left this workspace.
#[tauri::command]
pub async fn bd_repo_remove(
    cwd: String,
    path: String,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<u32> {
    let path = need_path(&path)?;
    let output = runner::run_bd_locked(
        &write_lock,
        &["repo", "remove", path, "--json"],
        &PathBuf::from(cwd),
    )
    .await?;
    Ok(count(&data(output), "issues_deleted"))
}

#[tauri::command]
pub async fn bd_repo_sync(
    cwd: String,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<RepoSyncOutcome> {
    let output = runner::run_bd_locked(
        &write_lock,
        &["repo", "sync", "--json"],
        &PathBuf::from(cwd),
    )
    .await?;
    Ok(parse_sync(&data(output)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_the_list_with_and_without_additional_repos() {
        let none = parse_list(&json!({"additional": null, "primary": "."}));
        assert_eq!(none.primary, ".");
        assert!(none.additional.is_empty());
        let two = parse_list(&json!({"additional": ["/a", "~/b"]}));
        assert_eq!(two.additional, vec!["/a", "~/b"]);
        assert_eq!(two.primary, ".");
    }

    #[test]
    fn reads_a_sync() {
        let outcome = parse_sync(&json!({
            "issues_imported": 2, "repos_skipped": 1, "repos_synced": 3, "synced": true
        }));
        assert_eq!(
            outcome,
            RepoSyncOutcome {
                imported: 2,
                synced: 3,
                skipped: 1
            }
        );
        assert_eq!(parse_sync(&json!({})).imported, 0);
    }

    #[test]
    fn refuses_empty_paths_and_flags() {
        assert!(need_path("  ").is_err());
        assert!(need_path("--force").is_err());
        assert_eq!(need_path(" /tmp/x ").unwrap(), "/tmp/x");
    }
}
