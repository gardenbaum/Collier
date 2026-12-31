//! Small gaps (wave «Sicherheitsnetz und Vorlagen», package 4):
//! `bd lint` for one issue and `bd rename` of an issue ID.

use crate::beads::{runner, BdError, BdResult};
use serde_json::Value;
use std::path::PathBuf;

/// Section headings `bd lint` misses for the issue, e.g.
/// `## Acceptance Criteria`. bd answers without the envelope.
fn missing_sections(value: &Value, id: &str) -> Vec<String> {
    let data = value.get("data").unwrap_or(value);
    data["results"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|r| r["id"].as_str() == Some(id))
        .flat_map(|r| r["missing"].as_array().cloned().unwrap_or_default())
        .filter_map(|m| {
            m.as_str()
                .map(|s| s.trim_start_matches('#').trim().to_owned())
        })
        .filter(|s| !s.is_empty())
        .collect()
}

/// The part of an ID before its first '-': the database prefix.
fn prefix(id: &str) -> Option<&str> {
    id.split_once('-').map(|(p, _)| p).filter(|p| !p.is_empty())
}

/// bd accepts any ID, also one with another database's prefix, which
/// would make the issue hard to find. Collier keeps the prefix.
fn check_rename(old: &str, new: &str) -> BdResult<()> {
    let invalid = |message: String| Err(BdError::InvalidInput { message });
    let Some(old_prefix) = prefix(old) else {
        return invalid(format!("{old} has no prefix"));
    };
    if new == old {
        return invalid("the new ID is the same as the old one".into());
    }
    if prefix(new) != Some(old_prefix) || new.len() <= old_prefix.len() + 1 {
        return invalid(format!("the new ID must start with {old_prefix}-"));
    }
    if !new
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        return invalid("the new ID may only contain letters, digits, '-', '_' and '.'".into());
    }
    Ok(())
}

/// `bd lint <id> --json`: missing recommended sections of one issue.
#[tauri::command]
pub async fn bd_lint(cwd: String, id: String) -> BdResult<Vec<String>> {
    if id.is_empty() || id.starts_with('-') {
        return Err(BdError::InvalidInput {
            message: "invalid issue ID".into(),
        });
    }
    let value = runner::run_bd_json(&["lint", &id, "--json"], &PathBuf::from(cwd)).await?;
    Ok(missing_sections(&value, &id))
}

/// `bd rename <old> <new>`: bd also rewrites references, dependencies,
/// labels and comments. bd refuses an ID that already exists.
#[tauri::command]
pub async fn bd_rename(
    cwd: String,
    id: String,
    new_id: String,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<()> {
    let new_id = new_id.trim().to_owned();
    check_rename(&id, &new_id)?;
    let path = PathBuf::from(&cwd);
    runner::run_bd_locked(&write_lock, &["rename", &id, &new_id], &path).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_missing_sections_of_the_issue() {
        let v = json!({"total": 1, "results": [
            {"id": "fx-1", "missing": ["## Acceptance Criteria", "## Steps to Reproduce"]},
            {"id": "fx-2", "missing": ["## Other"]}
        ]});
        assert_eq!(
            missing_sections(&v, "fx-1"),
            vec!["Acceptance Criteria", "Steps to Reproduce"]
        );
        assert!(missing_sections(&json!({"total": 0, "results": null}), "fx-1").is_empty());
    }

    #[test]
    fn renames_keep_the_prefix() {
        assert!(check_rename("fx-32z", "fx-login").is_ok());
        assert!(check_rename("fx-mol-ppy", "fx-release").is_ok());
        assert!(check_rename("fx-32z", "xx-login").is_err());
        assert!(check_rename("fx-32z", "fx-").is_err());
        assert!(check_rename("fx-32z", "fx-32z").is_err());
        assert!(check_rename("fx-32z", "fx-a b").is_err());
        assert!(check_rename("nodash", "nodash-x").is_err());
    }
}
