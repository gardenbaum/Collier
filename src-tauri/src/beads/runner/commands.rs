//! The runner's Tauri commands: raw `bd` calls from the UI (with the
//! write lock unless the command is known to be a read) and the
//! version and path checks.

use super::*;

// ============================================================================
// Tauri command wrappers
// ============================================================================
/// `#[tauri::command]` wrapper for `run_bd`. Takes the args and cwd
/// over the bridge as owned `String`s because the tauri-specta IPC
/// layer requires owned types; we borrow back to `&str` for the
/// runner.
///
/// Anything that may write takes the workspace's write lock like the
/// app's own edits; only commands known to be read-only skip it, so
/// a quick `bd show` isn't held up by a running sync.
#[tauri::command]
pub async fn run_bd_command(
    args: Vec<String>,
    cwd: String,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> Result<BdOutput, BdError> {
    let path = std::path::PathBuf::from(&cwd);
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    // Raw commands are never shared with other reads (C02).
    if is_read_only_command(&arg_refs) {
        run_bd_unshared(&arg_refs, &path).await
    } else {
        run_bd_locked(&write_lock, &arg_refs, &path).await
    }
}

/// The server poll's `bd sql --json "SELECT DOLT_HASHOF_TABLE(…)"`
/// (`remote_poll::hash_query`): read-only, but `sql` in general is not.
pub(super) fn is_hash_probe(args: &[&str]) -> bool {
    matches!(args, ["sql", "--json", query] if query.starts_with("SELECT DOLT_HASHOF_TABLE("))
}

/// Whether `bd <args>` only reads. Unknown commands count as writes.
pub(super) fn is_read_only_command(args: &[&str]) -> bool {
    // bd refuses every write under `--readonly`. Work-01: the sync
    // status (`--readonly dolt remote list`, `--readonly diff …`)
    // runs on its own; counted as a write it bumped the generation,
    // the watcher's snapshot went stale and every detail asked bd.
    if args.contains(&"--readonly") {
        return true;
    }
    let mut words = args.iter().copied().filter(|a| !a.starts_with('-'));
    let Some(command) = words.next() else {
        // `bd --version`, `bd --help`
        return true;
    };
    let sub = words.next();
    match command {
        "list" | "show" | "ready" | "blocked" | "search" | "stats" | "status" | "count"
        | "info" | "help" | "version" | "where" | "graph" | "stale" | "orphans" | "statuses"
        | "history" | "diff" | "lint" | "query" | "children" | "memories" => true,
        // Work-01: reads the detail and the tool views run. Listed so
        // they share flights and, above all, do not bump the workspace
        // generation: a bump marks the watcher's snapshot stale, and
        // every detail after it had to ask bd (`bd lint` runs on each
        // detail open).
        "provenance" => matches!(sub, Some("log" | "by-ref")),
        "vc" => matches!(sub, Some("status" | "log")),
        "state" => matches!(sub, Some("list")),
        "formula" => matches!(sub, Some("list" | "show")),
        "backup" | "federation" => matches!(sub, Some("status")),
        "events" => matches!(sub, Some("tail")),
        "dep" => matches!(sub, Some("list" | "tree" | "cycles")),
        "gate" => matches!(sub, Some("list" | "show")),
        "label" => matches!(sub, Some("list" | "list-all")),
        "config" => matches!(sub, Some("get" | "list")),
        "comments" => !matches!(sub, Some("add" | "delete" | "edit")),
        "swarm" => matches!(sub, Some("list" | "status")),
        "merge-slot" => matches!(sub, Some("check")),
        "mol" => matches!(
            sub,
            Some("progress" | "current" | "stale" | "show" | "last-activity")
        ),
        "worktree" => matches!(sub, Some("list" | "info")),
        // Wave 2027 A2/A4: the service registry lives outside the
        // workspace; `bd repo list` only reads config.yaml.
        "remote" => matches!(
            sub,
            Some("list" | "show" | "status" | "whoami" | "providers")
        ),
        "repo" => matches!(sub, Some("list")),
        _ => false,
    }
}

/// `#[tauri::command]` wrapper for `check_bd_version`. Returns the
/// version as a `"major.minor.patch"` string so the frontend can
/// display it directly without reformatting.
///
/// `cwd` is the open project, if any: its mise config may provide the
/// `bd`. Runs on every project switch, so it uses the cached lookup; a
/// miss is never cached, and the diagnosis that follows a failure looks
/// afresh.
#[tauri::command]
pub async fn check_bd_version_cmd(cwd: Option<String>) -> Result<String, BdError> {
    let cwd = cwd.filter(|c| !c.trim().is_empty()).map(PathBuf::from);
    let (major, minor, patch) = check_bd_version_in(cwd.as_deref()).await?;
    Ok(format!("{major}.{minor}.{patch}"))
}

/// Absolute path of the `bd` binary Collier uses for `cwd` (the open
/// project, if any), as resolved by the runner (preference, project
/// toolchain, PATH, login shell, well-known locations). Shown in the
/// preferences so the user can see what auto-detection picked.
#[tauri::command]
pub async fn bd_executable_path_cmd(cwd: Option<String>) -> Result<String, BdError> {
    let cwd = cwd.filter(|c| !c.trim().is_empty()).map(PathBuf::from);
    Ok(bd_launch(cwd.as_deref()).await?.path.display().to_string())
}

/// `#[tauri::command]` wrapper for `check_schema_version`.
#[tauri::command]
pub async fn check_schema_version_cmd(cwd: String) -> Result<u32, BdError> {
    let path = std::path::PathBuf::from(&cwd);
    check_schema_version(&path).await
}
