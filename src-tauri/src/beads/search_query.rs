//! `bd search` and `bd query` commands.
//!
//! `bd search <q> --json` and `bd query <q> --json`, read through the
//! Beads adapter ([`crate::beads::adapter`]).

use crate::beads::adapter;
use crate::beads::{BdResult, Issue, IssueRow};
use std::path::{Path, PathBuf};

/// Run `bd search <query> --json` in `cwd` and return matching issues.
#[tauri::command]
pub async fn bd_search(cwd: String, query: String) -> BdResult<Vec<IssueRow>> {
    rows(read(&PathBuf::from(&cwd), &["search", &query, "--json"]).await)
}

/// Run `bd query <query> --json` in `cwd` and return matching issues.
#[tauri::command]
pub async fn bd_query(cwd: String, query: String) -> BdResult<Vec<IssueRow>> {
    rows(read(&PathBuf::from(&cwd), &["query", &query, "--json"]).await)
}

async fn read(path: &Path, argv: &[&str]) -> BdResult<Vec<Issue>> {
    adapter::source_for(path).issues(path, argv).await
}

/// Search results are lists: rows, as everywhere else.
fn rows(issues: BdResult<Vec<Issue>>) -> BdResult<Vec<IssueRow>> {
    issues.map(|issues| issues.into_iter().map(Issue::into_row).collect())
}
