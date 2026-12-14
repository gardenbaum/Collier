//! `bd list --json` with structured filters.
//!
//! Thin wrapper over `runner::run_bd_issues` that builds the argv
//! (`bd list --all <filters> --json`) from the frontend's
//! `ListFilters` struct. The envelope JSON parsing is folded into
//! `run_bd_issues`, so `bd_list` only owns argv construction.

use crate::beads::{runner, BdResult, Issue};
use crate::bindings::types::ListFilters;

/// Run `bd list <filters> --json` in `cwd` and return the matching issues.
///
/// `ListFilters::to_args` produces the flag argv; the runner's envelope
/// parsing kicks in because we append `--json`. The envelope is decoded
/// into `Vec<Issue>` by `runner::run_bd_issues`.
#[tauri::command]
pub async fn bd_list(cwd: String, filters: ListFilters) -> BdResult<Vec<Issue>> {
    // ponytail: pass `--all` so `bd list` returns every issue including
    // closed ones. Without it, `bd list` hides status=closed by default
    // (the Beads CLI's "active only" filter), which silently shrinks the
    // list the user sees and breaks any spec/caller that assumes a
    // known total (e.g. the M1 e2e specs that wait for the full
    // 25-issue fixture). The frontend's status filter is the surface for
    // "hide closed" — the app should never hide them by default.
    let mut argv: Vec<String> = Vec::with_capacity(filters.to_args().len() + 3);
    argv.push("list".to_string());
    argv.push("--all".to_string());
    argv.extend(filters.to_args());
    argv.push("--json".to_string());
    let arg_refs: Vec<&str> = argv.iter().map(String::as_str).collect();
    let issues = runner::run_bd_issues(&arg_refs, &std::path::PathBuf::from(&cwd)).await?;
    // Multi-value priority / type / assignee filters cannot be
    // expressed on the bd CLI (Collier-328); apply them here.
    if filters.needs_post_filter() {
        return Ok(issues.into_iter().filter(|i| filters.matches(i)).collect());
    }
    Ok(issues)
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
