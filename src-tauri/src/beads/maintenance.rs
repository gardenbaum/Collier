//! Store maintenance for embedded workspaces (wave «Zeit und
//! Aufräumen», follow-up Collier-lvg).
//!
//! bd's embedded Dolt store keeps every written chunk until a garbage
//! collection, and embedded mode never collects on its own. Reads get
//! slower as the store grows (Collier-qtc: 146 MB → 3 MB and about half
//! the read time after `bd gc`). Collier shows the store size in the
//! diagnostics and runs `bd gc --skip-decay` on request: no issue is
//! deleted, but bd also squashes Dolt commits older than 30 days.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use specta::Type;

use crate::beads::storage::{read_storage, StorageMode};
use crate::beads::{runner, BdError, BdResult};

const MB: f64 = 1_048_576.0;

/// Size of the workspace's embedded store. `None` for server modes
/// (the server owns its storage) and before the store exists.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StoreSize {
    pub size_mb: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GcOutcome {
    pub before_mb: f64,
    pub after_mb: f64,
}

fn embedded_store(cwd: &Path) -> Option<PathBuf> {
    let dir = cwd.join(".beads").join("embeddeddolt");
    (read_storage(cwd).mode == StorageMode::Embedded && dir.is_dir()).then_some(dir)
}

fn dir_bytes(path: &Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(path) else {
        return 0;
    };
    entries
        .flatten()
        .map(|e| match e.file_type() {
            Ok(t) if t.is_dir() => dir_bytes(&e.path()),
            Ok(t) if t.is_file() => e.metadata().map_or(0, |m| m.len()),
            _ => 0,
        })
        .sum()
}

fn size_of(cwd: &Path) -> StoreSize {
    StoreSize {
        size_mb: embedded_store(cwd).map(|dir| dir_bytes(&dir) as f64 / MB),
    }
}

/// Sizes from `bd gc --json` (`data.dolt_gc.size_*_bytes`; the
/// top level without the envelope).
fn gc_outcome(value: &Value) -> BdResult<GcOutcome> {
    let data = value.get("data").unwrap_or(value);
    let bytes = |key: &str| data["dolt_gc"][key].as_f64();
    match (bytes("size_before_bytes"), bytes("size_after_bytes")) {
        (Some(before), Some(after)) => Ok(GcOutcome {
            before_mb: before / MB,
            after_mb: after / MB,
        }),
        _ => Err(BdError::ParseError {
            message: format!("bd gc: no Dolt GC sizes in {value}"),
        }),
    }
}

/// Size of the embedded store; reads the directory off the UI thread.
#[tauri::command]
pub async fn bd_store_size(cwd: String) -> BdResult<StoreSize> {
    tokio::task::spawn_blocking(move || size_of(Path::new(&cwd)))
        .await
        .map_err(|e| BdError::IoError {
            message: format!("store size: {e}"),
        })
}

/// `bd gc --skip-decay --json` under the write lock: compacts old Dolt
/// commits and collects garbage, deletes no issue. Embedded only.
#[tauri::command]
pub async fn bd_gc(
    cwd: String,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<GcOutcome> {
    let path = PathBuf::from(&cwd);
    if embedded_store(&path).is_none() {
        return Err(BdError::InvalidInput {
            message: "only embedded workspaces are cleaned up from Collier".into(),
        });
    }
    let output =
        runner::run_bd_locked(&write_lock, &["gc", "--skip-decay", "--json"], &path).await?;
    let parsed = match output {
        runner::BdOutput::Json { value } => gc_outcome(&value),
        runner::BdOutput::Text { value } => Err(BdError::ParseError {
            message: format!("bd gc: expected JSON, got {value}"),
        }),
    };
    runner::settle_write(&path, parsed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_gc_sizes_with_and_without_envelope() {
        let sizes =
            json!({"dolt_gc": {"size_before_bytes": 2_097_152, "size_after_bytes": 1_048_576}});
        let expected = GcOutcome {
            before_mb: 2.0,
            after_mb: 1.0,
        };
        assert_eq!(
            gc_outcome(&json!({ "data": sizes.clone() })).expect("enveloped"),
            expected
        );
        assert_eq!(gc_outcome(&sizes).expect("flat"), expected);
        assert!(gc_outcome(&json!({"data": {}})).is_err());
    }

    #[test]
    fn sizes_only_embedded_stores() {
        let ws = tempfile::tempdir().expect("tempdir");
        assert_eq!(size_of(ws.path()).size_mb, None, "no store yet");
        let store = ws.path().join(".beads/embeddeddolt/db");
        std::fs::create_dir_all(&store).expect("mkdir");
        std::fs::write(store.join("journal"), vec![0u8; 1_048_576]).expect("write");
        assert_eq!(size_of(ws.path()).size_mb, Some(1.0));
        std::fs::write(
            ws.path().join(".beads/metadata.json"),
            r#"{"dolt_mode":"server"}"#,
        )
        .expect("write");
        assert_eq!(size_of(ws.path()).size_mb, None, "server owns its store");
    }
}
