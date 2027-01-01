//! The sample project of the first start (wave 2027 B6): the command
//! resolves the app's data folder, `beads::starter` does the rest.

use tauri::Manager;

use crate::beads::{BdError, BdResult};

/// Creates the sample project once and returns its folder.
#[tauri::command]
pub async fn create_sample_project(
    app: tauri::AppHandle,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<String> {
    let base = app.path().app_data_dir().map_err(|e| BdError::IoError {
        message: format!("app data folder: {e}"),
    })?;
    crate::beads::starter::create_sample_in(&base, &write_lock).await
}
