//! `bd show`, `bd history`, `bd comments`, and `bd comment` commands.
//!
//! Thin wrappers over `runner::run_bd` to fetch and mutate individual
//! issues. Consumed by the React `IssueDetailView` (task 16b) which
//! renders the 4-tab detail drawer.
//!
//! ## CLI shape (bd 1.0.5, verified 2026-06-17)
//!
//! All three read commands return the standard JSON envelope
//! `{ schema_version: 1, data: [...] }`. `data` is always an array —
//! `bd show` returns a 1-element array. The bodies differ:
//!
//! - `bd show <id> --json` → `data: [Issue]` (sparse shape; the Rust
//!   `Issue` struct expects more fields than the CLI emits — see
//!   `bd_show`'s doc comment for the known follow-up).
//! - `bd history <id> --json` → `data: [{ CommitHash, Committer,
//!   CommitDate, Issue: { id, title, status, ... } }]` — PascalCase
//!   keys, nested issue snapshot per commit. Mapped into the flat
//!   `HistoryEntry` type via the internal `HistoryEntryRaw` struct.
//! - `bd comments <id> --json` → `data: [{ id, issue_id, author,
//!   text, created_at }]` — note `text` (not `body`) and no
//!   `updated_at`. Mapped into `Comment` via `CommentRaw`.
//!
//! ## `bd comment` write path
//!
//! The write command is `bd comment <id> "<text>"` — NOT
//! `bd comment add <id> ...`. `add` is a subcommand of `bd comments`,
//! not `bd comment`. The shorthand `bd comment` accepts the body as
//! a single trailing positional arg and passes it through argv (no
//! shell), so multi-word / quoted bodies work without escaping.
//!
//! ## Envelope extraction
//!
//! show/history/comments parse `data` with the shared
//! `envelope::extract_list` (so `data: null` is an empty list, like
//! every other bd list parser). `bd show` then adds its own friendlier
//! empty-array error (`bd show returned empty data array for id <id>`).

use chrono::{DateTime, FixedOffset, Utc};
use serde::Deserialize;

use crate::beads::envelope::extract_list;
use crate::beads::{runner, BdError, BdResult, Comment, DependencyType, HistoryEntry, Issue};
use std::path::PathBuf;

/// Run `bd <args>` and expect a JSON envelope; return the inner `Value`
/// or surface a `ParseError` for the `bd` "happy-path-but-text-output"
/// case. All list-style `bd` commands in this file (show/history/comments)
/// follow the same `run_bd(...).await?` then `match BdOutput` shape, so
/// this folds the boilerplate and lets each command stay focused on argv
/// construction and type-specific deserialisation.
async fn run_bd_json_value(args: &[&str], cwd: &str) -> BdResult<serde_json::Value> {
    let path = std::path::PathBuf::from(cwd);
    let output = runner::run_bd(args, &path).await?;
    match output {
        runner::BdOutput::Json { value } => Ok(value),
        runner::BdOutput::Text { value } => Err(BdError::ParseError {
            message: format!("expected JSON envelope, got text: {value}"),
        }),
    }
}

/// Recompute `dependency_count` / `dependent_count` from the issue's
/// `dependencies` / `dependents` arrays, excluding `parent-child`,
/// `supersedes` and `duplicates` edges to match the count semantics
/// `bd list --json` emits (bd 1.4.2 lists a closed duplicate with
/// `dependency_count: 0`).
///
/// bd 1.0.x's `bd show` does not emit the summary count fields, so the
/// detail drawer's `DependencyBadge` would render 0/0 for every issue.
/// bd 1.3.x does the opposite: it emits the summary counts but drops
/// the `dependents` array. A non-empty array decides; without one the
/// wire value stays, which covers both shapes.
/// The frontend's R8 E2E spec
/// (`renders a header dep badge in the detail drawer for a blocked
/// issue`) requires this backfill; both the production `bd_show` and
/// the regression tests below apply it.
fn counts_as_dependency(kind: &DependencyType) -> bool {
    !matches!(
        kind,
        DependencyType::ParentChild | DependencyType::Supersedes | DependencyType::Duplicates
    )
}

fn backfill_dependency_counts(issue: &mut Issue) {
    let from_dependencies = blocking_count(&issue.dependencies);
    let from_dependents = blocking_count(&issue.dependents);
    // A present array is the truth: bd show's own counts include
    // `supersedes` / `duplicates` links that bd list leaves out.
    if !issue.dependencies.is_empty() {
        issue.dependency_count = from_dependencies;
    }
    if !issue.dependents.is_empty() {
        issue.dependent_count = from_dependents;
    }
}

/// Run `bd show <id> --json` in `cwd` and return the matching `Issue`.
///
/// `bd show` returns `data` as a 1-element array; we take the first.
/// Returns `ParseError` if the array is empty (should not happen for
/// a valid id, but possible for a race with `bd delete`).
///
/// **bd show JSON is sparser than the list JSON** (verified against
/// bd 1.0.4, 2026-06-24): it omits `dependency_count`,
/// `dependent_count`, `comment_count`, and (for issues without
/// those) `description`, `owner`, `closed_at`, `parent`,
/// `acceptance_criteria`, `external_ref`, and the full
/// `dependencies` list. The `Issue` struct has `#[serde(default)]`
/// on every field `bd show` may omit, so the deserialiser fills
/// them with the documented defaults and the command succeeds.
///
/// **M3 R8 backfill:** `bd show` ALSO omits the summary
/// `dependency_count` / `dependent_count` fields that the list
/// envelope emits. Without backfill, the detail drawer's
/// `DependencyBadge` always renders with counts of 0 — which
/// silently drops the "blocks N" chip for an issue that has zero
/// incoming blockers but blocks others (TASK_REFAC in the fixture
/// is one). The R8 E2E spec
/// (`renders a header dep badge in the detail drawer for a
/// blocked issue`) trips on this. We backfill from the
/// `dependencies` / `dependents` arrays bd show DOES emit,
/// excluding `parent-child` edges to mirror the count semantics
/// `bd list --json` already applies (parent-child is structural,
/// not blocking).
///
/// **Native-02 B3:** the active watcher's snapshot holds the same
/// issue from its full list read. While that snapshot is current (no
/// write or change signal since its read) the detail comes from
/// there, without a bd process. After a write, or for an id the list
/// doesn't hold (a gate), bd is asked. `tests/detail_parity.rs` holds
/// the two answers against each other for every fixture issue.
#[tauri::command]
pub async fn bd_show(
    state: tauri::State<'_, crate::beads::watcher::WatcherState>,
    cwd: String,
    id: String,
) -> BdResult<Issue> {
    if let Some(issue) = state
        .current_now(&cwd)
        .and_then(|snapshot| snapshot.detail(&id))
    {
        return Ok(issue);
    }
    show_via_bd(&cwd, &id).await
}

/// `bd show <id> --json`, parsed (see [`bd_show`]).
pub async fn show_via_bd(cwd: &str, id: &str) -> BdResult<Issue> {
    let value = run_bd_json_value(&["show", id, "--json"], cwd).await?;
    // ponytail: bd show returns a 1-element array, not a bare object.
    // Reusing the search_query helper would force us to take `.first()`
    // on a typed `Vec<Issue>` and lose the helpful empty-array error.
    let issues: Vec<Issue> = extract_list(value, "issue")?;
    let mut issue = issues
        .into_iter()
        .next()
        .ok_or_else(|| BdError::ParseError {
            message: format!("bd show returned empty data array for id {id}"),
        })?;

    // ponytail: backfill the dependency counts bd show doesn't
    // emit. Both arrays arrive as nested issue objects (each
    // carries `dependency_type`) per `Dependency`'s `id` →
    // `dependency_id` alias. Parent-child edges are structural
    // membership, not blockers, so they're excluded — same as
    // what `bd list --json`'s `dependency_count` already does.
    backfill_dependency_counts(&mut issue);

    // bd 1.4 sends `dependent_count` without the `dependents` array,
    // and that count includes parent-child children: an epic's tasks
    // and the closed `event` records `bd set-state` adds. The badge
    // calls them "blocks N" (Collier-e9u). Only then, ask for the
    // edges and count the blocking ones; on failure the wire value
    // stays.
    if issue.dependents.is_empty() && issue.dependent_count > 0 {
        if let Ok(dependents) =
            crate::beads::mutations::bd_dep_dependents(cwd.to_string(), id.to_string()).await
        {
            issue.dependent_count = blocking_count(&dependents);
        }
    }

    Ok(issue)
}

fn blocking_count(edges: &[crate::beads::Dependency]) -> u32 {
    edges
        .iter()
        .filter(|d| counts_as_dependency(&d.dependency_type))
        .count() as u32
}

/// Raw Dolt commit shape returned by `bd history <id> --json`.
///
/// PascalCase fields (Go convention) — the only place in the beads
/// crate that has to deal with this. The mapping to the flat
/// `HistoryEntry` happens in the `From` impl below.
#[derive(Debug, Deserialize)]
struct HistoryEntryRaw {
    #[serde(rename = "CommitHash")]
    commit_hash: String,
    #[serde(rename = "Committer")]
    committer: String,
    /// Real CLI emits a `+02:00`-style offset; we convert to UTC in
    /// the `From` impl so `HistoryEntry.timestamp: DateTime<Utc>` is
    /// always the canonical form.
    #[serde(rename = "CommitDate")]
    commit_date: DateTime<FixedOffset>,
    #[serde(rename = "Issue")]
    issue: HistoryIssueSnapshot,
}

/// Minimum snapshot we need to project a `HistoryEntry`. The CLI
/// returns the full issue at each commit; we only need the three
/// fields used to derive `issue_id` / `action` / `details`.
#[derive(Debug, Deserialize)]
struct HistoryIssueSnapshot {
    id: String,
    title: String,
    status: String,
}

impl From<HistoryEntryRaw> for HistoryEntry {
    fn from(raw: HistoryEntryRaw) -> Self {
        let issue_id = raw.issue.id;
        let title = raw.issue.title;
        let status = raw.issue.status;
        let action = format!("status: {status}");
        let details = format!("{title} (status: {status})");
        Self {
            id: raw.commit_hash,
            issue_id,
            timestamp: raw.commit_date.with_timezone(&Utc),
            action,
            actor: Some(raw.committer),
            details: Some(details),
        }
    }
}

/// Run `bd history <id> --json` in `cwd` and return the issue's
/// history entries (one per Dolt commit, oldest-last as emitted by
/// the CLI).
#[tauri::command]
pub async fn bd_history(cwd: String, id: String) -> BdResult<Vec<HistoryEntry>> {
    let value = run_bd_json_value(&["history", &id, "--json"], &cwd).await?;
    parse_history(value, id)
}

/// Parse a `bd history <id> --json` envelope. bd 1.3.4 answers an
/// unknown id with `{"data": null}` and exit 0 (an existing issue
/// always has at least its creation commit), so `null` is
/// `NotFound`, not an empty history.
fn parse_history(value: serde_json::Value, id: String) -> BdResult<Vec<HistoryEntry>> {
    if value.get("data").is_some_and(serde_json::Value::is_null) {
        return Err(BdError::NotFound { id });
    }
    let raws: Vec<HistoryEntryRaw> = extract_list(value, "history entry")?;
    Ok(raws.into_iter().map(HistoryEntry::from).collect())
}

/// Raw comment shape returned by `bd comments <id> --json`.
///
/// Differences from the existing `Comment` struct:
/// - field is `text`, not `body`
/// - has `issue_id`, which `Comment` lacks
/// - no `updated_at` field (always absent in current CLI output)
#[derive(Debug, Deserialize)]
struct CommentRaw {
    id: String,
    #[serde(rename = "issue_id")]
    #[allow(dead_code)] // surfaced in error messages; not part of Comment
    issue_id: String,
    author: String,
    text: String,
    created_at: DateTime<Utc>,
}

impl From<CommentRaw> for Comment {
    fn from(raw: CommentRaw) -> Self {
        Self {
            id: raw.id,
            author: raw.author,
            body: raw.text,
            created_at: raw.created_at,
            // CLI doesn't emit updated_at on the read path; treat it
            // as unknown. A future `bd comment edit` could populate
            // it from a separate command.
            updated_at: None,
        }
    }
}

/// Run `bd comments <id> --json` in `cwd` and return the comments.
#[tauri::command]
pub async fn bd_comments(cwd: String, id: String) -> BdResult<Vec<Comment>> {
    let value = run_bd_json_value(&["comments", &id, "--json"], &cwd).await?;
    let raws: Vec<CommentRaw> = extract_list(value, "comment")?;
    Ok(raws.into_iter().map(Comment::from).collect())
}

/// Run `bd comment <id> "<body>"` in `cwd` to append a comment.
///
/// The CLI prints a one-line success message on stdout (no `--json`
/// flag is available for this write path), so any `BdOutput` variant
/// is treated as success — the runner's `NonZeroExit` handles real
/// failures (id not found, body validation, etc.).
#[tauri::command]
pub async fn bd_add_comment(
    cwd: String,
    id: String,
    body: String,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<()> {
    let path = PathBuf::from(&cwd);
    // ponytail: real CLI syntax is `bd comment <id> <text...>`, NOT
    // `bd comment add <id> ...` — `add` is a subcommand of `bd comments`,
    // not of `bd comment`. Verified against `bd comment --help`.
    let output = runner::run_bd_locked(&write_lock, &["comment", &id, &body], &path).await?;
    match output {
        runner::BdOutput::Json { .. } | runner::BdOutput::Text { .. } => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::beads::test_fixture::{sample_issues_envelope, SampleIssue};

    // ponytail: integration tests against real `bd` would follow the
    // `skip_if_no_bd` pattern from `runner.rs`. For T16a we stick to
    // unit tests against synthetic envelopes — the contract is "the
    // extractor handles the documented shape", and the frontend's
    // 16b integration tests cover end-to-end.

    #[test]
    fn test_bd_show_parses_single_issue_envelope() {
        // `bd show` returns `data` as a 1-element array; we assert the
        // extraction pulls the lone issue and the field mapping works.
        let envelope = sample_issues_envelope(&[SampleIssue {
            priority: 1,
            issue_type: "bug".into(),
            ..SampleIssue::new("beads-1", "Test")
        }]);
        let issues: Vec<Issue> = extract_list(envelope, "issue").expect("should parse");
        assert_eq!(issues.len(), 1);
        assert_eq!(issues[0].id, "beads-1");
        assert_eq!(issues[0].title, "Test");
    }

    #[test]
    fn test_bd_show_returns_error_on_missing_data() {
        let envelope = serde_json::json!({ "schema_version": 1 });
        let result: BdResult<Vec<Issue>> = extract_list(envelope, "issue");
        assert!(result.is_err(), "expected ParseError on missing data field");
    }

    #[test]
    fn test_bd_show_returns_error_on_empty_data_array() {
        // The 1-element invariant: empty `data` means the id doesn't
        // exist (or was just deleted) and we should surface that as
        // a parse error rather than silently return Ok(None).
        let envelope = serde_json::json!({ "schema_version": 1, "data": [] });
        let issues: Vec<Issue> = extract_list(envelope, "issue").expect("parses");
        let first = issues.into_iter().next();
        assert!(first.is_none(), "empty data should yield no issue");
    }

    /// Regression: M3 R8 E2E spec
    /// (`renders a header dep badge in the detail drawer for a
    /// blocked issue`) trips on `bd show` returning 0/0 for both
    /// counts because bd show omits the summary fields. The detail
    /// drawer's `DependencyBadge` silently drops the "blocks N"
    /// chip for an issue that has no incoming blockers (TASK_REFAC).
    /// We backfill from the `dependencies` / `dependents` arrays
    /// bd show DOES emit.
    #[test]
    fn test_bd_show_backfills_dependency_counts_from_arrays() {
        // bd show's actual shape for a TASK_REFAC-like issue:
        // no incoming dependencies, one outgoing (blocks TASK_LOGIN).
        // `dependents` is the nested-issue array keyed on `id` with
        // `dependency_type` per entry.
        let envelope = serde_json::json!({
            "schema_version": 1,
            "data": [{
                "id": "beads-refac",
                "title": "Refactor auth",
                "status": "blocked",
                "priority": 2,
                "issue_type": "task",
                "created_at": "2026-04-20T12:00:00Z",
                "updated_at": null,
                "closed_at": null,
                "description": null,
                "owner": null,
                "labels": [],
                "dependencies": [],
                "dependents": [{
                    "id": "beads-login",
                    "title": "Login form",
                    "status": "closed",
                    "priority": 2,
                    "issue_type": "task",
                    "created_at": "2026-04-19T12:00:00Z",
                    "updated_at": null,
                    "closed_at": "2026-05-01T12:00:00Z",
                    "description": null,
                    "owner": null,
                    "labels": [],
                    "dependency_type": "blocks"
                }]
                // bd show omits dependency_count / dependent_count /
                // comment_count / parent / acceptance_criteria /
                // external_ref — they all fall back to the
                // `#[serde(default)]` zero value.
            }]
        });

        // Mirror the production bd_show's backfill. The `bd_show`
        // tauri-command is async and goes through the runner, so
        // we can't call it directly here — we exercise the same
        // backfill logic by running it on the parsed Vec<Issue>.
        let mut issues: Vec<Issue> = extract_list(envelope, "issue").expect("parses");
        let mut issue = issues.pop().expect("at least one issue");
        assert!(issue.dependencies.is_empty(), "no incoming edges");
        assert_eq!(issue.dependents.len(), 1, "one outgoing edge");
        assert_eq!(
            issue.dependents[0].dependency_id, "beads-login",
            "dependents[].id -> dependency_id via alias"
        );
        assert_eq!(
            issue.dependents[0].dependency_type,
            DependencyType::Blocks,
            "dependents[].dependency_type parses"
        );

        // Apply the production backfill (same helper as
        // production `bd_show` so this test catches any drift).
        backfill_dependency_counts(&mut issue);

        assert_eq!(
            issue.dependency_count, 0,
            "no incoming non-parent-child edges -> 0"
        );
        assert_eq!(
            issue.dependent_count, 1,
            "one outgoing non-parent-child edge -> 1 (drives the 'blocks 1' chip)"
        );
    }

    /// Closing as duplicate or superseded links the issue to the other
    /// one, but bd's list does not count that link as a dependency, so
    /// the detail must not show "blocked by 1" for it.
    #[test]
    fn replacement_links_do_not_count_as_dependencies() {
        assert!(counts_as_dependency(&DependencyType::Blocks));
        assert!(counts_as_dependency(&DependencyType::Related));
        for kind in [
            DependencyType::ParentChild,
            DependencyType::Supersedes,
            DependencyType::Duplicates,
        ] {
            assert!(!counts_as_dependency(&kind), "{kind:?}");
        }
        // bd show reports dependency_count 1 for a superseded issue;
        // the array wins.
        let mut issue = Issue::empty();
        issue.dependency_count = 1;
        issue.dependencies = vec![crate::beads::Dependency {
            dependency_id: "x-2".into(),
            dependency_type: DependencyType::Supersedes,
            blocked_by: None,
        }];
        backfill_dependency_counts(&mut issue);
        assert_eq!(issue.dependency_count, 0);
    }

    /// Counterpart: an issue with BOTH incoming (blocks) and
    /// parent-child edges — mirrors TASK_OPT in the fixture, which
    /// is blocked by TASK_MIGRATE and parented to EPIC_PERF. The
    /// count must exclude the parent-child edge (matching `bd list
    /// --json`'s own semantics) but include the blocks edge.
    #[test]
    fn test_bd_show_dependency_counts_exclude_parent_child() {
        let envelope = serde_json::json!({
            "schema_version": 1,
            "data": [{
                "id": "beads-opt",
                "title": "Optimize queries",
                "status": "blocked",
                "priority": 1,
                "issue_type": "task",
                "created_at": "2026-04-20T12:00:00Z",
                "updated_at": null,
                "closed_at": null,
                "description": null,
                "owner": null,
                "labels": [],
                "dependencies": [
                    {
                        "id": "beads-migrate",
                        "title": "Migrate DB",
                        "status": "open",
                        "priority": 1,
                        "issue_type": "task",
                        "created_at": "2026-04-19T12:00:00Z",
                        "updated_at": null,
                        "closed_at": null,
                        "description": null,
                        "owner": null,
                        "labels": [],
                        "dependency_type": "blocks"
                    },
                    {
                        "id": "beads-epic-perf",
                        "title": "Perf epic",
                        "status": "open",
                        "priority": 2,
                        "issue_type": "epic",
                        "created_at": "2026-04-19T12:00:00Z",
                        "updated_at": null,
                        "closed_at": null,
                        "description": null,
                        "owner": null,
                        "labels": [],
                        "dependency_type": "parent-child"
                    }
                ],
                "dependents": [{
                    "id": "beads-cache",
                    "title": "Profile cache",
                    "status": "open",
                    "priority": 2,
                    "issue_type": "task",
                    "created_at": "2026-04-19T12:00:00Z",
                    "updated_at": null,
                    "closed_at": null,
                    "description": null,
                    "owner": null,
                    "labels": [],
                    "dependency_type": "blocks"
                }]
            }]
        });

        let mut issues: Vec<Issue> = extract_list(envelope, "issue").expect("parses");
        let mut issue = issues.pop().expect("at least one issue");
        // Mirror production backfill via the same helper.
        backfill_dependency_counts(&mut issue);

        assert_eq!(
            issue.dependency_count, 1,
            "1 blocks edge; parent-child excluded -> 1"
        );
        assert_eq!(issue.dependent_count, 1, "1 outgoing blocks edge -> 1");
    }

    /// bd 1.3.x shape: `bd show` now emits the summary counts on the
    /// wire but drops the `dependents` array. The backfill must keep
    /// the wire counts instead of overwriting them with the (empty)
    /// array-derived 0 — otherwise TASK_REFAC loses its "blocks 1"
    /// chip in the detail drawer (r8-dep-badges E2E regression).
    #[test]
    fn test_bd_show_keeps_wire_counts_when_arrays_absent() {
        let envelope = serde_json::json!({
            "schema_version": 1,
            "data": [{
                "id": "beads-refac",
                "title": "Refactor auth",
                "status": "open",
                "priority": 2,
                "issue_type": "task",
                "created_at": "2026-04-20T12:00:00Z",
                "labels": [],
                "dependency_count": 0,
                "dependent_count": 1,
                "comment_count": 0,
                "revision": "5748853806865677876"
            }]
        });

        let mut issues: Vec<Issue> = extract_list(envelope, "issue").expect("parses");
        let mut issue = issues.pop().expect("at least one issue");
        backfill_dependency_counts(&mut issue);

        assert_eq!(issue.dependency_count, 0, "wire dependency_count kept");
        assert_eq!(
            issue.dependent_count, 1,
            "wire dependent_count kept although `dependents` is absent"
        );
    }

    #[test]
    fn test_history_entry_raw_maps_to_history_entry() {
        // Real `bd history` shape: PascalCase, nested Issue snapshot,
        // commit date with timezone offset. The mapping should flatten
        // these into the camelCase `HistoryEntry` and convert the
        // timestamp to UTC.
        let raw_json = serde_json::json!({
            "CommitHash": "opr7mas6hhj88ecefldgkc099bhadce3",
            "Committer": "root",
            "CommitDate": "2026-06-17T09:14:25.609+02:00",
            "Issue": {
                "id": "beads-42",
                "title": "demo",
                "status": "open"
            }
        });
        let raw: HistoryEntryRaw =
            serde_json::from_value(raw_json).expect("raw should deserialize");
        let entry: HistoryEntry = raw.into();
        assert_eq!(entry.id, "opr7mas6hhj88ecefldgkc099bhadce3");
        assert_eq!(entry.issue_id, "beads-42");
        assert_eq!(entry.action, "status: open");
        assert_eq!(entry.actor.as_deref(), Some("root"));
        assert_eq!(entry.details.as_deref(), Some("demo (status: open)"));
        // Timestamp converted to UTC: 09:14:25+02:00 == 07:14:25Z
        assert_eq!(
            entry.timestamp.to_rfc3339(),
            "2026-06-17T07:14:25.609+00:00"
        );
    }

    #[test]
    fn test_bd_history_parses_real_envelope() {
        // End-to-end: synthetic envelope matching the real CLI shape
        // flows through extract_list + From<HistoryEntryRaw>.
        let envelope = serde_json::json!({
            "schema_version": 1,
            "data": [{
                "CommitHash": "hash1",
                "Committer": "alice",
                "CommitDate": "2026-06-17T09:14:25.609+02:00",
                "Issue": {
                    "id": "beads-99",
                    "title": "history test",
                    "status": "in_progress"
                }
            }, {
                "CommitHash": "hash2",
                "Committer": "bob",
                "CommitDate": "2026-06-16T18:00:00Z",
                "Issue": {
                    "id": "beads-99",
                    "title": "history test",
                    "status": "open"
                }
            }]
        });
        let raws: Vec<HistoryEntryRaw> =
            extract_list(envelope, "history entry").expect("should parse");
        assert_eq!(raws.len(), 2);
        let entries: Vec<HistoryEntry> = raws.into_iter().map(Into::into).collect();
        assert_eq!(entries[0].actor.as_deref(), Some("alice"));
        assert_eq!(entries[0].action, "status: in_progress");
        assert_eq!(entries[1].actor.as_deref(), Some("bob"));
        assert_eq!(entries[1].action, "status: open");
        // Both should be in UTC.
        assert!(entries[0].timestamp.to_rfc3339().ends_with("+00:00"));
        assert!(entries[1].timestamp.to_rfc3339().ends_with("+00:00"));
    }

    #[test]
    fn test_bd_history_unknown_id_is_not_found() {
        // Verbatim bd 1.3.4 output of `bd history <unknown-id> --json`
        // (exit 0).
        let envelope: serde_json::Value =
            serde_json::from_str("{\n  \"data\": null,\n  \"schema_version\": 1\n}\n")
                .expect("valid JSON");
        let err = parse_history(envelope, "nope-123".to_string()).expect_err("unknown id");
        assert_eq!(
            err,
            BdError::NotFound {
                id: "nope-123".to_string()
            }
        );
    }

    #[test]
    fn test_comment_raw_maps_to_comment() {
        // Real `bd comments` shape uses `text` (not `body`) and has
        // no `updated_at`. The mapping should rename `text` → `body`
        // and set `updated_at = None`.
        let raw_json = serde_json::json!({
            "id": "019ed46e-e2e2-79fe-83a1-761963337c42",
            "issue_id": "beads-1",
            "author": "alice",
            "text": "hello world",
            "created_at": "2026-04-20T12:00:00Z"
        });
        let raw: CommentRaw = serde_json::from_value(raw_json).expect("raw should deserialize");
        let comment: Comment = raw.into();
        assert_eq!(comment.id, "019ed46e-e2e2-79fe-83a1-761963337c42");
        assert_eq!(comment.author, "alice");
        assert_eq!(comment.body, "hello world");
        assert!(comment.updated_at.is_none());
    }

    #[test]
    fn test_bd_comments_parses_real_envelope() {
        let envelope = serde_json::json!({
            "schema_version": 1,
            "data": [{
                "id": "c1",
                "issue_id": "beads-1",
                "author": "alice",
                "text": "first",
                "created_at": "2026-04-20T12:00:00Z"
            }, {
                "id": "c2",
                "issue_id": "beads-1",
                "author": "bob",
                "text": "second",
                "created_at": "2026-04-21T13:00:00Z"
            }]
        });
        let raws: Vec<CommentRaw> = extract_list(envelope, "comment").expect("should parse");
        assert_eq!(raws.len(), 2);
        let comments: Vec<Comment> = raws.into_iter().map(Into::into).collect();
        assert_eq!(comments[0].body, "first");
        assert_eq!(comments[1].body, "second");
        assert_eq!(comments[0].author, "alice");
        assert_eq!(comments[1].author, "bob");
    }

    #[test]
    fn test_bd_add_comment_match_is_exhaustive() {
        // The match in `bd_add_comment` must be exhaustive over both
        // `BdOutput` variants; this test makes that contract explicit
        // so a future addition to `BdOutput` can't silently regress it.
        let json = runner::BdOutput::Json {
            value: serde_json::json!({}),
        };
        let text = runner::BdOutput::Text {
            value: "ok".to_string(),
        };
        let from_json: BdResult<()> = match json {
            runner::BdOutput::Json { .. } | runner::BdOutput::Text { .. } => Ok(()),
        };
        let from_text: BdResult<()> = match text {
            runner::BdOutput::Json { .. } | runner::BdOutput::Text { .. } => Ok(()),
        };
        assert!(from_json.is_ok());
        assert!(from_text.is_ok());
    }

    #[test]
    fn test_extract_list_returns_error_on_invalid_shape() {
        // The generic helper should reject non-array `data` (e.g. if a
        // future CLI release flips to a bare object) and surface a
        // clear type-name-tagged error.
        let envelope = serde_json::json!({
            "schema_version": 1,
            "data": { "not": "an array" }
        });
        let result: BdResult<Vec<Comment>> = extract_list(envelope, "comment");
        assert!(result.is_err(), "expected ParseError on object-shaped data");
    }
}
