//! Project knowledge (`bd memories` / `bd remember` / `bd forget`,
//! wave «Zeit und Aufräumen», package 4).
//!
//! bd keeps short notes per project that `bd prime` hands to every
//! agent session. Collier lists, adds and deletes them; searching
//! happens in the frontend over the listed notes (they are few and
//! short, so no IPC per keystroke).
//!
//! bd 1.4.2 answers `bd memories --json` with a flat object
//! `{"<key>": "<content>", …}`: under `data` in envelope mode (which
//! Collier always sets), at the top level next to `schema_version`
//! without it. Both shapes are accepted.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use specta::Type;

use crate::beads::{runner, BdError, BdResult};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct Memory {
    pub key: String,
    pub content: String,
}

/// Envelope fields bd mixes into the flat key/value object.
const META_KEYS: &[&str] = &["schema_version"];

/// The `data` payload in envelope mode, the value itself otherwise.
fn payload(mut value: Value) -> Value {
    match value.get_mut("data") {
        Some(data) => data.take(),
        None => value,
    }
}

fn memories_from_value(value: Value) -> BdResult<Vec<Memory>> {
    let payload = payload(value);
    let Value::Object(map) = payload else {
        return Err(BdError::ParseError {
            message: format!("bd memories: expected an object, got {payload}"),
        });
    };
    let mut out: Vec<Memory> = map
        .into_iter()
        .filter(|(key, _)| !META_KEYS.contains(&key.as_str()))
        .filter_map(|(key, content)| match content {
            Value::String(content) => Some(Memory { key, content }),
            _ => None,
        })
        .collect();
    out.sort_by(|a, b| a.key.cmp(&b.key));
    Ok(out)
}

/// `bd remember` stores, but recalls when the content is a bare key
/// that already exists. Collier only ever wants to store, so anything
/// but `action: remembered` is an error.
fn remembered(value: Value) -> BdResult<Memory> {
    let value = payload(value);
    let field = |name: &str| value.get(name).and_then(Value::as_str).map(str::to_owned);
    match (field("action").as_deref(), field("key"), field("value")) {
        (Some("remembered"), Some(key), Some(content)) => Ok(Memory { key, content }),
        (Some("recalled"), Some(key), _) => Err(BdError::InvalidInput {
            message: format!("\"{key}\" is the key of an existing memory; add a key to store it"),
        }),
        _ => Err(BdError::ParseError {
            message: format!("bd remember: unexpected answer {value}"),
        }),
    }
}

fn remember_args(content: &str, key: Option<&str>) -> BdResult<Vec<String>> {
    let content = content.trim();
    if content.is_empty() || content.starts_with('-') {
        return Err(BdError::InvalidInput {
            message: "a memory must not be empty or start with \"-\"".into(),
        });
    }
    let mut argv = vec!["remember".to_owned(), content.to_owned()];
    if let Some(key) = key.map(str::trim).filter(|k| !k.is_empty()) {
        argv.push("--key".to_owned());
        argv.push(key.to_owned());
    }
    argv.push("--json".to_owned());
    Ok(argv)
}

/// Every memory of the project, sorted by key.
#[tauri::command]
pub async fn bd_memories(cwd: String) -> BdResult<Vec<Memory>> {
    let value = runner::run_bd_json(&["memories", "--json"], Path::new(&cwd)).await?;
    memories_from_value(value)
}

/// `bd remember <content> [--key <key>] --json`. bd derives the key
/// from the content when none is given; an existing key is replaced.
#[tauri::command]
pub async fn bd_remember(
    cwd: String,
    content: String,
    key: Option<String>,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<Memory> {
    let argv = remember_args(&content, key.as_deref())?;
    let args: Vec<&str> = argv.iter().map(String::as_str).collect();
    let path = PathBuf::from(&cwd);
    let output = runner::run_bd_locked(&write_lock, &args, &path).await?;
    let parsed = match output {
        runner::BdOutput::Json { value } => remembered(value),
        runner::BdOutput::Text { value } => Err(BdError::ParseError {
            message: format!("bd remember: expected JSON, got {value}"),
        }),
    };
    runner::settle_write(&path, parsed)
}

/// `bd forget <key> --json`. An unknown key is a bd error.
#[tauri::command]
pub async fn bd_forget(
    cwd: String,
    key: String,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<()> {
    let path = PathBuf::from(&cwd);
    runner::run_bd_locked(&write_lock, &["forget", &key, "--json"], &path).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn lists_memories_sorted_without_envelope_fields() {
        let value = json!({
            "zeta": "last",
            "auth-jwt": "Auth uses JWT",
            "schema_version": 1,
        });
        let memories = memories_from_value(value).expect("parses");
        assert_eq!(
            memories,
            vec![
                Memory {
                    key: "auth-jwt".into(),
                    content: "Auth uses JWT".into()
                },
                Memory {
                    key: "zeta".into(),
                    content: "last".into()
                },
            ]
        );
        assert!(memories_from_value(json!([])).is_err());
        let enveloped = json!({"data": {"k": "v"}, "schema_version": 1});
        assert_eq!(
            memories_from_value(enveloped).expect("parses"),
            vec![Memory {
                key: "k".into(),
                content: "v".into()
            }]
        );
    }

    #[test]
    fn remember_accepts_only_a_store() {
        let stored = json!({"data": {"action": "remembered", "key": "k", "value": "v"}});
        assert_eq!(
            remembered(stored).expect("stored"),
            Memory {
                key: "k".into(),
                content: "v".into()
            }
        );
        let recalled = json!({"action": "recalled", "key": "k", "value": "v"});
        assert!(matches!(
            remembered(recalled),
            Err(BdError::InvalidInput { .. })
        ));
        assert!(matches!(
            remembered(json!({})),
            Err(BdError::ParseError { .. })
        ));
    }

    #[test]
    fn remember_args_trim_and_refuse_flags() {
        assert_eq!(
            remember_args("  note ", Some(" k ")).expect("ok"),
            vec!["remember", "note", "--key", "k", "--json"]
        );
        assert_eq!(
            remember_args("note", Some("  ")).expect("ok"),
            vec!["remember", "note", "--json"]
        );
        assert!(remember_args("   ", None).is_err());
        assert!(remember_args("-x", None).is_err());
    }
}
