//! Bulk actions (Collier-qht): one bd process for several ids.

use super::*;

// ---------------------------------------------------------------------------
// Bulk actions (Collier-qht)
// ---------------------------------------------------------------------------
//
// One `bd` process per bulk action: `bd update`, `bd close` and
// `bd label add` all take several ids. The output is not decoded —
// the frontend invalidates every `['beads', …]` query afterwards. A
// partial failure (e.g. bd refusing to close one issue) exits non-zero
// and surfaces as `BdError::NonZeroExit` with bd's per-id messages;
// the issues that did change are picked up by the refetch.

/// `bd update <id…> <flags> --json`. Empty `ids` or an empty
/// `UpdateInput` is a no-op.
#[tauri::command]
pub async fn bd_bulk_update(
    cwd: String,
    ids: Vec<String>,
    input: UpdateInput,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<()> {
    let Some(argv) = bulk_update_argv(&ids, &input) else {
        return Ok(());
    };
    run_bulk(&write_lock, &argv, &cwd).await
}

/// `bd close <id…> [--reason <r>] --json`. Empty `ids` is a no-op.
#[tauri::command]
pub async fn bd_bulk_close(
    cwd: String,
    ids: Vec<String>,
    reason: Option<String>,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<()> {
    let Some(argv) = bulk_close_argv(&ids, reason.as_deref()) else {
        return Ok(());
    };
    run_bulk(&write_lock, &argv, &cwd).await
}

/// `bd label add <id…> <label> --json`. Empty `ids` or a blank label
/// is a no-op.
#[tauri::command]
pub async fn bd_bulk_label_add(
    cwd: String,
    ids: Vec<String>,
    label: String,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<()> {
    let Some(argv) = bulk_label_add_argv(&ids, &label) else {
        return Ok(());
    };
    run_bulk(&write_lock, &argv, &cwd).await
}

async fn run_bulk(
    write_lock: &crate::beads::lock::WriteLock,
    argv: &[String],
    cwd: &str,
) -> BdResult<()> {
    let path = PathBuf::from(cwd);
    let arg_refs: Vec<&str> = argv.iter().map(String::as_str).collect();
    runner::run_bd_locked(write_lock, &arg_refs, &path).await?;
    Ok(())
}

fn bulk_update_argv(ids: &[String], input: &UpdateInput) -> Option<Vec<String>> {
    let flags = input.to_args();
    if ids.is_empty() || flags.is_empty() {
        return None;
    }
    let mut argv = vec!["update".to_string()];
    argv.extend(ids.iter().cloned());
    argv.extend(flags);
    argv.push("--json".to_string());
    Some(argv)
}

fn bulk_close_argv(ids: &[String], reason: Option<&str>) -> Option<Vec<String>> {
    if ids.is_empty() {
        return None;
    }
    let mut argv = vec!["close".to_string()];
    argv.extend(ids.iter().cloned());
    if let Some(r) = reason.map(str::trim).filter(|r| !r.is_empty()) {
        argv.push("--reason".to_string());
        argv.push(r.to_string());
    }
    argv.push("--json".to_string());
    Some(argv)
}

fn bulk_label_add_argv(ids: &[String], label: &str) -> Option<Vec<String>> {
    let label = label.trim();
    if ids.is_empty() || label.is_empty() {
        return None;
    }
    let mut argv = vec!["label".to_string(), "add".to_string()];
    argv.extend(ids.iter().cloned());
    argv.push(label.to_string());
    argv.push("--json".to_string());
    Some(argv)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ids(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn bulk_update_argv_puts_ids_before_flags() {
        let input = UpdateInput {
            assignee: Some("alice".to_string()),
            ..Default::default()
        };
        assert_eq!(
            bulk_update_argv(&ids(&["a-1", "a-2"]), &input).unwrap(),
            vec!["update", "a-1", "a-2", "--assignee", "alice", "--json"]
        );
        assert!(bulk_update_argv(&[], &input).is_none());
        assert!(bulk_update_argv(&ids(&["a-1"]), &UpdateInput::default()).is_none());
    }

    #[test]
    fn bulk_close_argv_with_and_without_reason() {
        assert_eq!(
            bulk_close_argv(&ids(&["a-1", "a-2"]), Some(" done ")).unwrap(),
            vec!["close", "a-1", "a-2", "--reason", "done", "--json"]
        );
        assert_eq!(
            bulk_close_argv(&ids(&["a-1"]), Some("  ")).unwrap(),
            vec!["close", "a-1", "--json"]
        );
        assert!(bulk_close_argv(&[], None).is_none());
    }

    #[test]
    fn bulk_label_add_argv_puts_label_last() {
        assert_eq!(
            bulk_label_add_argv(&ids(&["a-1", "a-2"]), " urgent ").unwrap(),
            vec!["label", "add", "a-1", "a-2", "urgent", "--json"]
        );
        assert!(bulk_label_add_argv(&ids(&["a-1"]), " ").is_none());
        assert!(bulk_label_add_argv(&[], "x").is_none());
    }
}
