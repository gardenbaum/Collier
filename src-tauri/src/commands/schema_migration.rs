//! `bd_migrate_schema`: the bd 1.5 schema update with a backup in the
//! app's data folder (`beads::migrate`).

use std::path::Path;

use tauri::Manager;

use crate::beads::migrate::{migrate_schema, MigrationOutcome};
use crate::beads::{BdError, BdResult};

/// Back up `.beads` to `<app data>/schema-backups`, migrate, and push
/// a remote-backed database (`push`).
#[tauri::command]
pub async fn bd_migrate_schema(
    app: tauri::AppHandle,
    cwd: String,
    force: bool,
    push: bool,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<MigrationOutcome> {
    let backups = app
        .path()
        .app_data_dir()
        .map_err(|e| BdError::IoError {
            message: format!("app data dir: {e}"),
        })?
        .join("schema-backups");
    migrate_schema(Path::new(&cwd), backups, force, push, &write_lock).await
}
