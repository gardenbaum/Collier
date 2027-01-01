//! `bd merge-slot`: the exclusive slot agents take before they resolve
//! merge conflicts, so only one of them rebases at a time (Wave C,
//! package 1). The slot is an issue `<prefix>-merge-slot`; bd keeps
//! the holder and a priority-ordered queue of waiters in its metadata.
//!
//! bd answers these subcommands flat even with `BD_JSON_ENVELOPE`
//! (checked with 1.4.2 and 1.5.1), and an error as `{ "data": { "error" } }`
//! or as a flat `error` beside the fields. Both are read here.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use specta::Type;

use crate::beads::{runner, BdError, BdResult};

/// State of the workspace's merge slot (`bd merge-slot check`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct MergeSlot {
    /// Id of the slot issue, also when it doesn't exist yet.
    pub id: String,
    /// `false` until `bd merge-slot create` ran.
    pub exists: bool,
    /// Who holds the slot; `None` when it is free.
    pub holder: Option<String>,
    /// Queue of agents waiting for the slot, first in line first.
    pub waiters: Vec<String>,
}

/// What to do with the slot.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum MergeSlotAction {
    /// Create the slot issue.
    Create,
    /// Take the free slot as the bd actor (git user.name by default).
    Acquire,
    /// Join the queue while someone else holds it.
    Wait,
    /// Free the slot, whoever holds it (for a crashed agent, too).
    Release,
}

fn data(value: &Value) -> &Value {
    value.get("data").unwrap_or(value)
}

fn error_of(value: &Value) -> Option<String> {
    data(value)
        .get("error")
        .and_then(Value::as_str)
        .map(str::to_owned)
}

/// Parse `bd merge-slot check --json`.
pub fn parse_check(value: &Value) -> BdResult<MergeSlot> {
    let v = data(value);
    let id = v
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| BdError::ParseError {
            message: format!("bd merge-slot check: no id in {value}"),
        })?
        .to_owned();
    let missing = error_of(value).is_some_and(|e| e.contains("not found"));
    if let Some(error) = error_of(value).filter(|_| !missing) {
        return Err(BdError::InvalidInput { message: error });
    }
    let holder = v
        .get("holder")
        .and_then(Value::as_str)
        .filter(|h| !h.trim().is_empty())
        .map(str::to_owned);
    let waiters = v
        .get("waiters")
        .and_then(Value::as_array)
        .map(|w| {
            w.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    Ok(MergeSlot {
        id,
        exists: !missing,
        holder,
        waiters,
    })
}

async fn check(path: &std::path::Path) -> BdResult<MergeSlot> {
    parse_check(&runner::run_bd_json(&["merge-slot", "check", "--json"], path).await?)
}

/// `bd merge-slot check --json`.
#[tauri::command]
pub async fn bd_merge_slot(cwd: String) -> BdResult<MergeSlot> {
    check(&PathBuf::from(&cwd)).await
}

/// Run `action` on the slot under the write lock and return its state
/// afterwards.
#[tauri::command]
pub async fn bd_merge_slot_act(
    cwd: String,
    action: MergeSlotAction,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<MergeSlot> {
    let path = PathBuf::from(&cwd);
    let args: &[&str] = match action {
        MergeSlotAction::Create => &["merge-slot", "create", "--json"],
        MergeSlotAction::Acquire => &["merge-slot", "acquire", "--json"],
        MergeSlotAction::Wait => &["merge-slot", "acquire", "--wait", "--json"],
        MergeSlotAction::Release => &["merge-slot", "release", "--json"],
    };
    settle(runner::run_bd_locked(&write_lock, args, &path).await)?;
    check(&path).await
}

/// bd exits 1 when `acquire` does not get the slot, also when `--wait`
/// queued the caller (`"waiting": true`), which is what was asked.
pub fn settle(result: BdResult<runner::BdOutput>) -> BdResult<()> {
    let value = match result {
        Ok(runner::BdOutput::Json { value }) => value,
        Ok(runner::BdOutput::Text { .. }) => return Ok(()),
        Err(BdError::NonZeroExit { stdout, stderr, .. }) => {
            let Ok(value) = serde_json::from_str::<Value>(&stdout) else {
                return Err(BdError::InvalidInput {
                    message: if stderr.trim().is_empty() {
                        stdout
                    } else {
                        stderr
                    },
                });
            };
            value
        }
        Err(e) => return Err(e),
    };
    if let Some(message) = error_of(&value) {
        return Err(BdError::InvalidInput { message });
    }
    let v = data(&value);
    if v.get("acquired").and_then(Value::as_bool) == Some(false)
        && v.get("waiting").and_then(Value::as_bool) != Some(true)
    {
        let holder = v.get("holder").and_then(Value::as_str).unwrap_or("?");
        return Err(BdError::InvalidInput {
            message: format!("merge slot is held by {holder}"),
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_a_held_slot_with_its_queue() {
        let slot = parse_check(&json!({
            "available": false, "holder": "agent-a", "id": "ws-merge-slot",
            "waiters": ["agent-b", "agent-c"]
        }))
        .expect("parse");
        assert_eq!(
            slot,
            MergeSlot {
                id: "ws-merge-slot".into(),
                exists: true,
                holder: Some("agent-a".into()),
                waiters: vec!["agent-b".into(), "agent-c".into()],
            }
        );
    }

    #[test]
    fn a_missing_slot_is_not_an_error() {
        let slot = parse_check(&json!({
            "available": false, "error": "not found", "id": "ws-merge-slot"
        }))
        .expect("parse");
        assert!(!slot.exists);
        assert_eq!(slot.holder, None);
        assert!(slot.waiters.is_empty());
    }

    #[test]
    fn a_free_slot_has_no_holder_and_null_waiters() {
        let slot = parse_check(&json!({
            "data": {"available": true, "holder": null, "id": "x-merge-slot", "waiters": null}
        }))
        .expect("parse");
        assert!(slot.exists && slot.holder.is_none() && slot.waiters.is_empty());
    }

    fn exit1(stdout: &str) -> BdResult<runner::BdOutput> {
        Err(BdError::NonZeroExit {
            code: 1,
            stdout: stdout.into(),
            stderr: String::new(),
        })
    }

    #[test]
    fn queueing_is_success_and_a_held_slot_is_not() {
        assert!(settle(exit1(
            r#"{"acquired":false,"holder":"a","position":1,"waiting":true}"#
        ))
        .is_ok());
        let held = settle(exit1(r#"{"acquired":false,"holder":"a"}"#)).expect_err("held");
        assert_eq!(
            held,
            BdError::InvalidInput {
                message: "merge slot is held by a".into()
            }
        );
        assert!(settle(Ok(runner::BdOutput::Json {
            value: json!({"data": {"error": "slot held by , not x"}})
        }))
        .is_err());
    }

    #[test]
    fn other_errors_surface() {
        assert!(parse_check(&json!({"id": "x", "error": "database locked"})).is_err());
    }
}
