//! Beads adapter (Tempo-01 package 1, Collier-2ob.7): the one door
//! through which the core reads issues from bd.
//!
//! Every read that answers with issues goes through an [`IssueSource`]:
//! the watcher's full read, the views' filtered lists, ready, search,
//! the graph and the insights. Today the only source is the CLI
//! ([`Cli`], one `bd` process per read through [`runner`]). A second
//! source can stand beside it (`bd serve` for Dolt-server workspaces,
//! Tempo-01 package 3) without touching the callers: they ask
//! [`source_for`] and never build `bd list` argv for a full read or
//! parse issue envelopes themselves. `tests/architecture.rs` keeps it
//! that way.
//!
//! Writes and the many single-purpose commands (sync, GitHub, compact,
//! templates, …) still call [`runner`] directly: they are bd features
//! with one caller each, not issue reads, and the write lock and the
//! write outcome live there.
//!
//! The issue shape bd prints and the core's [`Issue`] are the same
//! today (bd 1.4: one JSON object per issue, priority as a number), so
//! there is no separate `BdIssue` type: the parse happens here and only
//! here, and `tests/cli_contract.rs` checks the shape against real bd.
//! If bd's shape and the core's ever drift apart, the mapping belongs
//! in this file.

use std::future::Future;
use std::path::Path;
use std::pin::Pin;

use serde_json::Value;

use crate::beads::{envelope, runner, BdError, BdResult, Issue};

/// Every issue, closed ones included, unlimited even when a
/// `list.limit` is configured: the read the watcher folds.
///
/// `--all` alone is already unlimited on bd 1.3.4 and 1.4.x, but a
/// configured `list.limit` and bd's terminal default (50) are
/// documented to apply when neither flag is given, so the explicit
/// `--limit 0` keeps the contract independent of bd's precedence
/// rules (Collier-7f6).
///
/// Gates are the one exception: `bd list --all` hides them and only
/// an explicit `--type gate` (or bd ≥1.4's `--include-gates`) returns
/// them, so the frontend fetches them separately while the Gate
/// filter is active (`useFilteredIssues`).
pub const FULL_LIST_ARGV: [&str; 5] = ["list", "--all", "--limit", "0", "--json"];

/// An answer that is still on its way.
pub type Reply<'a, T> = Pin<Box<dyn Future<Output = BdResult<T>> + Send + 'a>>;

/// Which pool a read runs in (see `read_share`): a view waits for the
/// answer, the watcher reads in the background.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lane {
    Interactive,
    Background,
}

/// Where the core gets issues from.
pub trait IssueSource: Send + Sync {
    /// Every issue of the workspace ([`FULL_LIST_ARGV`]).
    fn all<'a>(&'a self, cwd: &'a Path, lane: Lane) -> Reply<'a, Vec<Issue>>;

    /// The issues bd answers for `argv`, a read that prints issues
    /// (`list` with filters, `ready`, `search`, `query`).
    fn issues<'a>(&'a self, cwd: &'a Path, argv: &'a [&'a str]) -> Reply<'a, Vec<Issue>>;

    /// Issues whose `updated_at` lies after `since` (RFC 3339), closed
    /// ones included. bd does not move `updated_at` for a new comment,
    /// label or dependency, and a deleted issue simply disappears, so
    /// this never replaces a full read; it only shows an update early.
    fn updated_since<'a>(
        &'a self,
        cwd: &'a Path,
        since: &'a str,
        lane: Lane,
    ) -> Reply<'a, Vec<Issue>>;

    /// Number of issues, closed ones included.
    fn count<'a>(&'a self, cwd: &'a Path, lane: Lane) -> Reply<'a, u64>;

    /// One issue in full, as `bd show` prints it (dependencies and
    /// dependents as nested issues).
    fn show<'a>(&'a self, cwd: &'a Path, id: &'a str) -> Reply<'a, Issue>;
}

/// The bd CLI: one process per read, coordinated by `read_share`.
#[derive(Debug, Default, Clone, Copy)]
pub struct Cli;

/// The source for `cwd`: `bd serve` where it runs for the workspace
/// (Dolt-server mode, `crate::beads::serve`), the CLI otherwise.
pub fn source_for(cwd: &Path) -> Box<dyn IssueSource> {
    match crate::beads::serve::served(cwd) {
        Some(served) => Box::new(crate::beads::serve::ServedSource::new(served)),
        None => Box::new(Cli),
    }
}

async fn run(argv: &[&str], cwd: &Path, lane: Lane) -> BdResult<Value> {
    let out = match lane {
        Lane::Interactive => runner::run_bd(argv, cwd).await?,
        Lane::Background => runner::run_bd_background(argv, cwd).await?,
    };
    match out {
        runner::BdOutput::Json { value } => Ok(value),
        runner::BdOutput::Text { value } => Err(BdError::ParseError {
            message: format!(
                "expected JSON from bd {}, got text: {}",
                argv.first().copied().unwrap_or(""),
                value.chars().take(200).collect::<String>()
            ),
        }),
    }
}

/// Issues out of a bd answer (envelope or bare list).
pub fn parse_issues(value: Value) -> BdResult<Vec<Issue>> {
    envelope::extract_issues(value)
}

/// The one issue out of a `bd show` answer (a one-element list).
pub fn parse_shown(value: Value, id: &str) -> BdResult<Issue> {
    let issues: Vec<Issue> = envelope::extract_list(value, "issue")?;
    issues
        .into_iter()
        .next()
        .ok_or_else(|| BdError::ParseError {
            message: format!("bd show returned empty data array for id {id}"),
        })
}

/// The count out of `bd count --json` (`{"count": n}`, with or without
/// the envelope).
pub fn parse_count(value: &Value) -> BdResult<u64> {
    let data = value.get("data").unwrap_or(value);
    data.get("count")
        .and_then(Value::as_u64)
        .ok_or_else(|| BdError::ParseError {
            message: format!("bd count: no count in {value}"),
        })
}

/// `bd query` for issues updated after `since`.
pub fn updated_since_argv(since: &str) -> [String; 6] {
    [
        "query".into(),
        format!("updated>{since}"),
        "--all".into(),
        "--limit".into(),
        "0".into(),
        "--json".into(),
    ]
}

impl IssueSource for Cli {
    fn all<'a>(&'a self, cwd: &'a Path, lane: Lane) -> Reply<'a, Vec<Issue>> {
        Box::pin(async move { parse_issues(run(&FULL_LIST_ARGV, cwd, lane).await?) })
    }

    fn issues<'a>(&'a self, cwd: &'a Path, argv: &'a [&'a str]) -> Reply<'a, Vec<Issue>> {
        Box::pin(async move { parse_issues(run(argv, cwd, Lane::Interactive).await?) })
    }

    fn updated_since<'a>(
        &'a self,
        cwd: &'a Path,
        since: &'a str,
        lane: Lane,
    ) -> Reply<'a, Vec<Issue>> {
        Box::pin(async move {
            let argv = updated_since_argv(since);
            let refs: Vec<&str> = argv.iter().map(String::as_str).collect();
            parse_issues(run(&refs, cwd, lane).await?)
        })
    }

    fn count<'a>(&'a self, cwd: &'a Path, lane: Lane) -> Reply<'a, u64> {
        Box::pin(async move { parse_count(&run(&["count", "--json"], cwd, lane).await?) })
    }

    fn show<'a>(&'a self, cwd: &'a Path, id: &'a str) -> Reply<'a, Issue> {
        Box::pin(async move {
            parse_shown(
                run(&["show", id, "--json"], cwd, Lane::Interactive).await?,
                id,
            )
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn count_reads_bare_and_enveloped_answers() {
        assert_eq!(
            parse_count(&json!({"count": 7, "schema_version": 1})).unwrap(),
            7
        );
        assert_eq!(
            parse_count(&json!({"schema_version": 1, "data": {"count": 3}})).unwrap(),
            3
        );
        assert!(parse_count(&json!({"total": 3})).is_err());
    }

    #[test]
    fn updated_since_asks_bd_query_for_every_issue() {
        let argv = updated_since_argv("2026-12-26T19:00:00Z");
        assert_eq!(
            argv,
            [
                "query",
                "updated>2026-12-26T19:00:00Z",
                "--all",
                "--limit",
                "0",
                "--json"
            ]
        );
    }

    #[test]
    fn the_full_read_is_unlimited_and_includes_closed_issues() {
        assert!(FULL_LIST_ARGV.contains(&"--all"));
        let limit = FULL_LIST_ARGV.iter().position(|a| *a == "--limit").unwrap();
        assert_eq!(FULL_LIST_ARGV[limit + 1], "0");
    }
}
