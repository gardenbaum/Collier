//! `bd search` and `bd query` commands.
//!
//! Thin wrappers over `runner::run_bd_issues` that invoke
//! `bd search <q> --json` and `bd query <q> --json`. The envelope
//! parsing (run_bd → match → extract) is folded into the helper,
//! so each command is a single call.

use crate::beads::{runner, BdResult, Issue, IssueRow};
use std::path::PathBuf;

/// Run `bd search <query> --json` in `cwd` and return matching issues.
#[tauri::command]
pub async fn bd_search(cwd: String, query: String) -> BdResult<Vec<IssueRow>> {
    rows(runner::run_bd_issues(&["search", &query, "--json"], &PathBuf::from(&cwd)).await)
}

/// Run `bd query <query> --json` in `cwd` and return matching issues.
#[tauri::command]
pub async fn bd_query(cwd: String, query: String) -> BdResult<Vec<IssueRow>> {
    rows(runner::run_bd_issues(&["query", &query, "--json"], &PathBuf::from(&cwd)).await)
}

/// Search results are lists: rows, as everywhere else.
fn rows(issues: BdResult<Vec<Issue>>) -> BdResult<Vec<IssueRow>> {
    issues.map(|issues| issues.into_iter().map(Issue::into_row).collect())
}
