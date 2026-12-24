//! `bd list --json` with structured filters.
//!
//! Thin wrapper over `runner::run_bd_issues` that builds the argv
//! (`bd list --all <filters> --json`) from the frontend's
//! `ListFilters` struct. The envelope JSON parsing is folded into
//! `run_bd_issues`, so `bd_list` only owns argv construction.

use crate::beads::{runner, BdResult, Issue, IssueRow};
use crate::bindings::types::ListFilters;

/// argv of a complete issue list: every status (`--all`) and no row
/// cap (`--limit 0`), as JSON.
///
/// `--all` alone is already unlimited on bd 1.3.4 and 1.4.x, but a
/// configured `list.limit` and bd's terminal default (50) are
/// documented to apply when neither flag is given, so the explicit
/// `--limit 0` keeps the contract independent of bd's precedence
/// rules (Collier-7f6). Every reader that needs the whole workspace
/// (the list command, the watcher, the graph) goes through here.
///
/// Gates are the one exception: `bd list --all` hides them and only
/// an explicit `--type gate` (or bd ≥1.4's `--include-gates`) returns
/// them, so the frontend fetches them separately while the Gate
/// filter is active (`useFilteredIssues`).
pub const FULL_LIST_ARGV: [&str; 5] = ["list", "--all", "--limit", "0", "--json"];

/// argv for `bd list` with `filters`: `--all`, the filter flags, an
/// explicit `--limit` or `--limit 0`, then `--json`. Never emits a
/// flag twice.
pub fn list_argv(filters: &ListFilters) -> Vec<String> {
    let filter_args = filters.to_args();
    let mut argv: Vec<String> = Vec::with_capacity(filter_args.len() + 5);
    argv.push("list".to_string());
    argv.push("--all".to_string());
    argv.extend(filter_args);
    if filters.limit.is_none() {
        argv.push("--limit".to_string());
        argv.push("0".to_string());
    }
    argv.push("--json".to_string());
    argv
}

/// Run `bd list <filters> --json` in `cwd` and return the matching issues.
///
/// `--all` makes `bd list` return closed issues too: without it bd
/// hides them by default, which silently shrinks the list the user
/// sees. The frontend's status filter is the surface for "hide
/// closed"; the app never hides them by default.
///
/// The unfiltered list is what the active watcher's snapshot holds:
/// it is answered from there without a bd process (Native-02 B1), at
/// once when the snapshot is current, else by the watcher's next
/// read. Without a watcher for `cwd`, or when that read fails, bd is
/// asked as for any filtered list.
#[tauri::command]
pub async fn bd_list(
    state: tauri::State<'_, crate::beads::watcher::WatcherState>,
    cwd: String,
    filters: ListFilters,
) -> BdResult<Vec<IssueRow>> {
    if filters.is_unfiltered() {
        if let Some(snapshot) = state.current(&cwd).await {
            return Ok(snapshot.owned_rows());
        }
    }
    let path = std::path::PathBuf::from(&cwd);
    // Multi-value priority / type / assignee filters cannot be
    // expressed on the bd CLI (Collier-328); apply them here. The
    // limit then has to apply after that filter, or bd would cut the
    // list before it and return fewer matches than asked for.
    if filters.needs_post_filter() {
        let unlimited = ListFilters {
            limit: None,
            ..filters.clone()
        };
        let argv = list_argv(&unlimited);
        let arg_refs: Vec<&str> = argv.iter().map(String::as_str).collect();
        let issues = runner::run_bd_issues(&arg_refs, &path).await?;
        let cap = filters.limit.map_or(usize::MAX, |n| n as usize);
        return Ok(issues
            .into_iter()
            .filter(|i| filters.matches(i))
            .take(cap)
            .map(Issue::into_row)
            .collect());
    }
    let argv = list_argv(&filters);
    let arg_refs: Vec<&str> = argv.iter().map(String::as_str).collect();
    let issues = runner::run_bd_issues(&arg_refs, &path).await?;
    Ok(issues.into_iter().map(Issue::into_row).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::beads::envelope;
    use crate::beads::test_fixture::{sample_issues_envelope, SampleIssue};
    use crate::beads::{
        IssuePriority, IssueType, ISSUE_STATUS_CLOSED, ISSUE_STATUS_IN_PROGRESS, ISSUE_STATUS_OPEN,
    };

    /// The contract: empty `ListFilters` -> no extra CLI args between
    /// `list` and `--json`. Guards against accidental `--search ""` or
    /// similar no-op flags being added by future filter dimensions.
    #[test]
    fn test_to_args_with_empty_filters_returns_no_filter_args() {
        let filters = ListFilters::default();
        assert!(filters.to_args().is_empty());
    }

    /// Status repeats per value; several priorities stay out of the
    /// argv (bd keeps only the last repeated `--priority`) and are
    /// applied by `ListFilters::matches` instead (Collier-328).
    #[test]
    fn test_to_args_with_status_and_priority() {
        let filters = ListFilters {
            status: Some(vec![
                ISSUE_STATUS_OPEN.to_string(),
                ISSUE_STATUS_CLOSED.to_string(),
            ]),
            priority: Some(vec![IssuePriority::P0, IssuePriority::P2]),
            ..Default::default()
        };
        let args = filters.to_args();
        assert_eq!(args, vec!["--status", "open", "--status", "closed"]);
    }

    /// `search` and `limit` are single-value flags (not repeatable).
    #[test]
    fn test_to_args_with_search_and_limit() {
        let filters = ListFilters {
            search: Some("foo".to_string()),
            limit: Some(10),
            ..Default::default()
        };
        let args = filters.to_args();
        assert_eq!(args, vec!["--search", "foo", "--limit", "10"]);
    }

    /// A complete list asks for every status and no row cap, exactly
    /// once each (Collier-7f6).
    #[test]
    fn full_list_argv_is_unlimited_and_includes_closed() {
        let argv = list_argv(&ListFilters::default());
        assert_eq!(argv, FULL_LIST_ARGV.to_vec());
    }

    /// An explicit limit replaces `--limit 0` instead of adding a
    /// second `--limit`.
    #[test]
    fn explicit_limit_is_kept_and_not_doubled() {
        let argv = list_argv(&ListFilters {
            limit: Some(3),
            search: Some("x".into()),
            ..Default::default()
        });
        assert_eq!(
            argv,
            vec!["list", "--all", "--search", "x", "--limit", "3", "--json"]
        );
        assert_eq!(argv.iter().filter(|a| *a == "--limit").count(), 1);
        assert_eq!(argv.iter().filter(|a| *a == "--all").count(), 1);
        assert_eq!(argv.iter().filter(|a| *a == "--json").count(), 1);
    }

    /// Verifies the list envelope shape parses through the shared
    /// `envelope::extract_issues` helper.
    #[test]
    fn test_extract_data_parses_valid_list_envelope() {
        let envelope = sample_issues_envelope(&[SampleIssue {
            status: "in_progress".into(),
            priority: 1,
            ..SampleIssue::new("beads-list-1", "List envelope issue")
        }]);
        let issues = envelope::extract_issues(envelope).expect("should parse");
        assert_eq!(issues.len(), 1);
        assert_eq!(issues[0].id, "beads-list-1");
        assert_eq!(issues[0].status, ISSUE_STATUS_IN_PROGRESS.to_string());
        assert_eq!(issues[0].priority, IssuePriority::P1);
        assert_eq!(issues[0].issue_type, IssueType::Task);
    }
}
