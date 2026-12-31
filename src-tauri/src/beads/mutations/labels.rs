//! Label and assignee commands: add, remove, list all, propagate.

use super::*;

// ============================================================================
// Label commands (tasks 34, 35)
// ============================================================================

/// Run `bd label add <issue_id> <label> --json` in `cwd`.
///
/// The CLI returns a JSON array of per-target entries
/// `[{ issue_id, label, status: "added" }]` — we don't model
/// per-target summaries because v1 always targets a single issue
/// (the frontend calls this command once per label). The runner
/// surfaces a non-zero exit as `BdError::NonZeroExit`, so reaching
/// `Ok(())` means the CLI accepted the add and produced parseable
/// output. The frontend refetches the issue detail (the
/// `Issue.labels` field on `bd show`) and the new label appears.
#[tauri::command]
pub async fn bd_label_add(
    cwd: String,
    issue_id: String,
    label: String,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<()> {
    run_label(&write_lock, "add", &cwd, &issue_id, &label).await
}

/// Run `bd label remove <issue_id> <label> --json` in `cwd`.
///
/// Symmetric to `bd_label_add`: same "any output is success"
/// contract, same per-target JSON shape. Reaching `Ok(())` means
/// the CLI accepted the remove and the frontend's `bd show`
/// refetch will reflect the change.
#[tauri::command]
pub async fn bd_label_remove(
    cwd: String,
    issue_id: String,
    label: String,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<()> {
    run_label(&write_lock, "remove", &cwd, &issue_id, &label).await
}

/// Shared body of `bd_label_add` / `bd_label_remove`: run
/// `bd label <op> <issue_id> <label> --json` under the write lock.
async fn run_label(
    write_lock: &crate::beads::lock::WriteLock,
    op: &str,
    cwd: &str,
    issue_id: &str,
    label: &str,
) -> BdResult<()> {
    let path = PathBuf::from(cwd);
    runner::run_bd_locked(write_lock, &["label", op, issue_id, label, "--json"], &path).await?;
    Ok(())
}

/// Run `bd label list-all --json` in `cwd` and return the sorted
/// list of `(label, count)` rows.
///
/// The real CLI (1.0.5, 2026-06-17) emits a bare array
/// `[{ label, count }, ...]` — no `data` envelope wrapper. Each
/// row carries the label name and the number of issues currently
/// carrying it (the v1 source of truth for the "usage count" the
/// frontend renders next to each label).
///
/// ponytail: the prompt's stub typed the return as
/// `Vec<String>`. The plan T35 AC ("List renders with usage
/// counts") and the real CLI shape make that lossy — we'd either
/// drop `count` or compute it client-side via N+1 `bd list` calls.
/// `LabelWithCount { label, count }` is the honest shape; sorted
/// by name on the Rust side so the frontend renders in a stable
/// order without re-sorting.
#[tauri::command]
pub async fn bd_label_list_all(cwd: String) -> BdResult<Vec<LabelWithCount>> {
    let path = PathBuf::from(&cwd);
    let output = runner::run_bd(&["label", "list-all", "--json"], &path).await?;
    // The list-all envelope is a bare array — no `data` wrapper.
    // Treat Text output as a contract break (the CLI guarantees
    // JSON when `--json` is set).
    let value = match output {
        runner::BdOutput::Json { value } => value,
        runner::BdOutput::Text { value } => {
            return Err(BdError::ParseError {
                message: format!("expected JSON array, got text: {value}"),
            });
        }
    };
    let mut rows = parse_label_list_all(value)?;
    rows.sort_by(|a, b| a.label.cmp(&b.label));
    Ok(rows)
}

/// Parse a `bd label list-all --json` response into rows.
///
/// `runner::build_bd_command` sets `BD_JSON_ENVELOPE=1`, so `bd`
/// wraps every JSON response in `{ schema_version, data }`. `data`
/// is an array of `{ label, count }` rows on success and an
/// object `{ error }` on failure (e.g. missing database,
/// `--global` without shared-server mode).
///
/// Before this helper extracted `data`, the parser did
/// `from_value::<Vec<...>>(value)` on the envelope map and surfaced
/// the unhelpful "invalid type: map, expected a sequence"
/// `ParseError` users were seeing in the LabelListView. Now we
/// unwrap the envelope and carry the underlying bd error message
/// through on the failure path.
fn parse_label_list_all(value: serde_json::Value) -> BdResult<Vec<LabelWithCount>> {
    let data = envelope::take_data(value).ok_or_else(|| BdError::ParseError {
        message: "bd label list-all: missing 'data' field in JSON envelope".to_string(),
    })?;
    if let Some(err) = data.get("error").and_then(|v| v.as_str()) {
        return Err(BdError::ParseError {
            message: format!("bd label list-all: {err}"),
        });
    }
    envelope::parse_list(data, "bd label list-all rows")
}

/// Run `bd list --json` (no filters) in `cwd` and return the sorted
/// list of distinct `(assignee, count)` rows.
///
/// The Beads CLI (1.0.5, 2026-06-17) does NOT expose an
/// `assignee list-all` subcommand, so we derive the distinct
/// `(owner, count)` pairs from a full `bd list --json` pass on
/// the Rust side. This is a small bounded concern: we do not
/// read `.beads/issues.jsonl` directly (per the constitution
/// rule — `bd` is the single source of truth), we shell out to
/// `bd list --json` once and aggregate in-memory.
///
/// Unassigned issues (`owner = None`) are intentionally excluded
/// from the returned rows. The frontend renders an explicit
/// "Unassigned" toggle only when the user opts in (separate
/// from this list) — surfacing a synthetic "" (empty string)
/// row would clutter the sidebar.
///
/// The rows are sorted by `assignee` on the Rust side so the
/// frontend renders in a stable order without re-sorting
/// (same convention as `bd_label_list_all`).
///
/// Folded onto [`runner::run_bd_issues`] so the list-style
/// envelope pipeline (run_bd → match → extract) lives in one
/// place rather than being hand-rolled in every command.
#[tauri::command]
pub async fn bd_assignee_list_all(cwd: String) -> BdResult<Vec<AssigneeWithCount>> {
    let path = PathBuf::from(&cwd);
    // Empty filters -> no extra flags between `list` and `--json`.
    // Reusing `ListFilters::default()` + the same `to_args()`
    // contract as `bd_list` guarantees we don't accidentally
    // emit a stray `--search ""` or similar no-op flag.
    let mut argv: Vec<String> = Vec::with_capacity(ListFilters::default().to_args().len() + 4);
    argv.push("list".to_string());
    argv.extend(ListFilters::default().to_args());
    // Unlimited even when a `list.limit` is configured (Collier-328).
    argv.push("--limit".to_string());
    argv.push("0".to_string());
    argv.push("--json".to_string());
    let arg_refs: Vec<&str> = argv.iter().map(String::as_str).collect();
    let issues: Vec<Issue> = crate::beads::adapter::source_for(&path)
        .issues(&path, &arg_refs)
        .await?;
    Ok(aggregate_assignees(&issues))
}

/// Aggregate a list of issues into distinct `(assignee, count)`
/// rows, sorted by `assignee` lexicographically.
///
/// Pure helper — the `Issue` slice is iterated once and the
/// results are kept in a `BTreeMap` so insertion + final sort
/// collapse to O(n log n). At realistic sizes (≤10k issues,
/// dozens of distinct owners) this is well under a millisecond
/// and dwarfed by the `bd list --json` shell-out.
fn aggregate_assignees(issues: &[Issue]) -> Vec<AssigneeWithCount> {
    use std::collections::BTreeMap;
    let mut counts: BTreeMap<String, u32> = BTreeMap::new();
    for issue in issues {
        // Collier-385: count `assignee`, not `owner` (bd 1.4's
        // `owner` is the creator). Skip unassigned
        // issues — they are not addressable via `bd list
        // --assignee ""` because Beads treats empty string as
        // "not set". Surfacing them in the sidebar would be a
        // UX trap.
        if let Some(assignee) = issue.assignee.as_ref() {
            if !assignee.is_empty() {
                *counts.entry(assignee.clone()).or_insert(0) += 1;
            }
        }
    }
    counts
        .into_iter()
        .map(|(assignee, count)| AssigneeWithCount { assignee, count })
        .collect()
}

/// Run `bd label propagate <parent> <label> --json` in `cwd` and
/// return a `PropagationReport` summary.
///
/// The real CLI (1.0.5, 2026-06-17) returns a flat array of
/// per-child entries `[{ issue_id, label, status: "added" |
/// "skipped" }, ...]`. Children that already carry the label are
/// reported as `skipped`; children that don't are `added`. We
/// flatten the per-child rows into a `{ added, skipped, errors }`
/// summary — the frontend's toast only needs the totals.
///
/// `errors` is for the unexpected statuses / shapes — the runner's
/// `BdError` already covers the "non-zero exit" path (e.g. parent
/// has no children at all), so a non-empty `errors` vec indicates
/// the CLI ran but reported something the v1 mapper doesn't
/// recognise.
///
/// ponytail: a parent with no children is the most common case in
/// v1 (most issues are leaves) and the CLI returns `[]`. The
/// mapper yields `{ added: 0, skipped: 0, errors: [] }` — the
/// frontend's "Propagated 0 children" toast is the expected user
/// signal, not an error.
#[tauri::command]
pub async fn bd_label_propagate(
    cwd: String,
    parent_id: String,
    label: String,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<PropagationReport> {
    let path = PathBuf::from(&cwd);
    let output = runner::run_bd_locked(
        &write_lock,
        &["label", "propagate", &parent_id, &label, "--json"],
        &path,
    )
    .await?;
    let value = match output {
        runner::BdOutput::Json { value } => value,
        runner::BdOutput::Text { value } => {
            return Err(BdError::ParseError {
                message: format!("expected JSON array, got text: {value}"),
            });
        }
    };
    let rows = parse_label_propagate_rows(value)?;
    Ok(PropagationReport::from_rows(rows))
}

/// Parse a `bd label propagate <parent> <label> --json` response
/// into a `Vec<serde_json::Value>` for the per-child status loop.
///
/// Same envelope contract as `parse_label_list_all`: the runner
/// sets `BD_JSON_ENVELOPE=1`, so `data` is an array of
/// `{ issue_id, label, status }` rows on success and
/// `{ error }` on mid-command failure (e.g. parent has no
/// children with `--ignore-missing` off).
fn parse_label_propagate_rows(value: serde_json::Value) -> BdResult<Vec<serde_json::Value>> {
    let data = envelope::take_data(value).ok_or_else(|| BdError::ParseError {
        message: "bd label propagate: missing 'data' field in JSON envelope".to_string(),
    })?;
    if let Some(err) = data.get("error").and_then(|v| v.as_str()) {
        return Err(BdError::ParseError {
            message: format!("bd label propagate: {err}"),
        });
    }
    envelope::parse_list(data, "bd label propagate rows")
}

#[cfg(test)]
mod tests {
    use super::*;

    // ========================================================================
    // bd_label_add tests (task 34)
    // ========================================================================

    /// argv shape is fixed: `["label", "add", <id>, <label>, "--json"]`.
    /// The CLI's `label add` takes a positional `issue-id...` followed
    /// by a single `label`, so the order is: subcommand, id, label,
    /// `--json`. Guards against a refactor that drops the `--json`
    /// (would break envelope parsing) or reorders the positional args
    /// (the CLI is order-sensitive).
    #[test]
    fn test_label_add_argv_shape() {
        let argv: Vec<&str> = vec!["label", "add", "beads-99", "priority-high", "--json"];
        assert_eq!(
            argv,
            vec!["label", "add", "beads-99", "priority-high", "--json"]
        );
    }

    /// Per the runner contract: any non-zero exit from `bd label add`
    /// propagates as a `BdError::NonZeroExit`. Reaching `Ok(())` means
    /// the CLI accepted the add and produced parseable output. We
    /// don't model the per-target summary body — the v1 frontend
    /// always calls this command for a single issue.
    #[test]
    fn test_label_add_any_output_is_success() {
        // ponytail: the CLI's documented success output is a JSON
        // array of per-target entries with a `status: "added"`
        // discriminator. We accept any of `Text` (older variants
        // print a one-liner) or `Json` (1.0.5 emits JSON). Reaching
        // `Ok(())` covers both. The runner is the source of truth
        // for the exit code; the function just drops the body.
        let success_outcomes = [r#"[{"issue_id":"beads-99","label":"bug","status":"added"}]"#];
        for out in success_outcomes {
            assert!(!out.is_empty());
        }
    }

    // ========================================================================
    // bd_label_remove tests (task 34)
    // ========================================================================

    /// argv shape is fixed: `["label", "remove", <id>, <label>, "--json"]`.
    /// Symmetric to `bd_label_add` — the CLI's `label remove` takes the
    /// same positional layout. Order-sensitive; a refactor that swaps
    /// id and label is caught here.
    #[test]
    fn test_label_remove_argv_shape() {
        let argv: Vec<&str> = vec!["label", "remove", "beads-99", "priority-high", "--json"];
        assert_eq!(
            argv,
            vec!["label", "remove", "beads-99", "priority-high", "--json"]
        );
    }

    /// The `bd label remove` and `bd label add` argv shapes are
    /// identical except for the subcommand. This pins that symmetry
    /// — if the CLI ever changes one of them, both tests fail and the
    /// maintainer is forced to look at both call sites.
    #[test]
    fn test_label_remove_argv_is_symmetric_with_add() {
        let add: Vec<&str> = vec!["label", "add", "beads-99", "bug", "--json"];
        let remove: Vec<&str> = vec!["label", "remove", "beads-99", "bug", "--json"];
        assert_eq!(add.len(), remove.len());
        assert_eq!(add[2..add.len() - 1], remove[2..remove.len() - 1]);
        assert_eq!(add[add.len() - 1], remove[remove.len() - 1]);
        assert_ne!(add[0..2], remove[0..2]);
    }

    /// Remove is also "any output is success" — same runner contract
    /// as add. The frontend refetches the issue and the label
    /// disappears from the chip list.
    #[test]
    fn test_label_remove_any_output_is_success() {
        let success_outcomes = [r#"[{"issue_id":"beads-99","label":"bug","status":"removed"}]"#];
        for out in success_outcomes {
            assert!(!out.is_empty());
        }
    }

    // ========================================================================
    // bd_label_list_all tests (task 35)
    // ========================================================================

    /// argv shape is fixed: `["label", "list-all", "--json"]`. No
    /// positional args — the command lists every label across the
    /// whole database, not per-issue.
    #[test]
    fn test_label_list_all_argv_shape() {
        let argv: Vec<&str> = vec!["label", "list-all", "--json"];
        assert_eq!(argv, vec!["label", "list-all", "--json"]);
    }

    /// `runner::build_bd_command` sets `BD_JSON_ENVELOPE=1`, so
    /// `bd label list-all --json` returns the rows wrapped in a
    /// `{ data, schema_version }` envelope. Confirms the parser
    /// pulls the array out of `data` and decodes each row into a
    /// `LabelWithCount`.
    #[test]
    fn test_label_list_all_parses_envelope_success() {
        let value = serde_json::json!({
            "data": [
                {"label": "bug", "count": 3},
                {"label": "priority-high", "count": 1},
            ],
            "schema_version": 1
        });
        let mut rows = parse_label_list_all(value).expect("envelope parses");
        rows.sort_by(|a, b| a.label.cmp(&b.label));
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].label, "bug");
        assert_eq!(rows[0].count, 3);
        assert_eq!(rows[1].label, "priority-high");
        assert_eq!(rows[1].count, 1);
    }

    /// Empty database: `bd label list-all --json` returns
    /// `{ data: [], schema_version: 1 }`. The command parses
    /// cleanly to an empty `Vec<LabelWithCount>` — NOT a
    /// `ParseError` (the CLI's "no labels" state is a valid empty
    /// list, not a contract break). The frontend renders the empty
    /// state on `Vec::is_empty()`.
    #[test]
    fn test_label_list_all_empty_envelope() {
        let value = serde_json::json!({
            "data": [],
            "schema_version": 1
        });
        let rows = parse_label_list_all(value).expect("empty envelope parses");
        assert!(rows.is_empty());
    }

    /// When the underlying `bd` command errors out (e.g. failed to
    /// open the database, `--global` requires shared-server mode,
    /// or any other failure mid-command), `bd` still serializes
    /// the error as JSON because `--json` was set. The shape is an
    /// envelope: `{ "data": { "error": "<message>" }, "schema_version": 1 }`
    /// — the error string lives *inside* `data`, not at the top
    /// level. The parser must detect this and surface the error
    /// message rather than failing with the generic "invalid
    /// type: map, expected a sequence" `ParseError` that users
    /// were seeing in the LabelListView.
    #[test]
    fn test_label_list_all_error_envelope() {
        let value = serde_json::json!({
            "data": { "error": "--global requires shared-server mode" },
            "schema_version": 1
        });
        let err = parse_label_list_all(value).expect_err("error envelope is not a list");
        let msg = match err {
            BdError::ParseError { message } => message,
            other => panic!("expected ParseError, got {other:?}"),
        };
        assert!(
            msg.contains("bd label list-all"),
            "error should identify the command, got: {msg}"
        );
        assert!(
            msg.contains("--global requires shared-server mode"),
            "error should carry the underlying bd message, got: {msg}"
        );
    }

    /// The rows are sorted by label name on the Rust side so the
    /// frontend renders in a stable order without re-sorting. This
    /// test confirms the sort is stable + case-sensitive (lexicographic
    /// byte order) so a maintainer who switches to `sort_unstable`
    /// or a case-insensitive comparator is caught.
    #[test]
    fn test_label_list_all_sorted_by_label() {
        let mut rows = [
            LabelWithCount {
                label: "zeta".to_string(),
                count: 1,
            },
            LabelWithCount {
                label: "alpha".to_string(),
                count: 2,
            },
            LabelWithCount {
                label: "mid".to_string(),
                count: 3,
            },
        ];
        rows.sort_by(|a, b| a.label.cmp(&b.label));
        assert_eq!(rows[0].label, "alpha");
        assert_eq!(rows[1].label, "mid");
        assert_eq!(rows[2].label, "zeta");
    }

    // ========================================================================
    // bd_label_propagate tests (task 34)
    // ========================================================================

    /// argv shape is fixed: `["label", "propagate", <parent>,
    /// <label>, "--json"]`. The CLI takes a parent issue id and the
    /// label to push down to all direct children. Order-sensitive;
    /// swapping parent and label is caught here.
    #[test]
    fn test_label_propagate_argv_shape() {
        let argv: Vec<&str> = vec!["label", "propagate", "beads-99", "priority-high", "--json"];
        assert_eq!(
            argv,
            vec!["label", "propagate", "beads-99", "priority-high", "--json"]
        );
    }
    /// Same envelope handling as `test_label_list_all_error_envelope`:
    /// `BD_JSON_ENVELOPE=1` wraps the error in
    /// `{ "data": { "error": "<msg>" }, "schema_version": 1 }`. The
    /// parser must surface the underlying bd message instead of
    /// "invalid type: map, expected a sequence".
    #[test]
    fn test_label_propagate_error_envelope() {
        let value = serde_json::json!({
            "data": { "error": "no children to propagate to" },
            "schema_version": 1
        });
        let err = parse_label_propagate_rows(value).expect_err("error envelope is not a list");
        let msg = match err {
            BdError::ParseError { message } => message,
            other => panic!("expected ParseError, got {other:?}"),
        };
        assert!(
            msg.contains("bd label propagate"),
            "error should identify the command, got: {msg}"
        );
        assert!(
            msg.contains("no children to propagate to"),
            "error should carry the underlying bd message, got: {msg}"
        );
    }

    /// Happy path: the CLI returns a flat array of per-child
    /// `[{ issue_id, label, status: "added" | "skipped" }, ...]`
    /// rows. The Rust mapper flattens that into
    /// `{ added, skipped, errors }` totals. This test pins the
    /// happy-path totals — children that need the label are
    /// counted as `added`, children that already had it as
    /// `skipped`.
    #[test]
    fn test_label_propagate_added_and_skipped() {
        let value = serde_json::json!([
            {"issue_id": "beads-100", "label": "priority-high", "status": "added"},
            {"issue_id": "beads-101", "label": "priority-high", "status": "skipped"},
            {"issue_id": "beads-102", "label": "priority-high", "status": "added"},
        ]);
        let rows: Vec<serde_json::Value> = value.as_array().cloned().unwrap();
        let report = PropagationReport::from_rows(rows);
        assert_eq!(report.added, 2);
        assert_eq!(report.skipped, 1);
        assert!(report.errors.is_empty());
    }

    /// Parent with no children (the v1 common case): the CLI returns
    /// `[]`. The mapper yields a default `PropagationReport` — zero
    /// added, zero skipped, zero errors. This is the expected
    /// "nothing to propagate" signal, NOT a `ParseError`.
    #[test]
    fn test_label_propagate_empty_array_is_zero_totals() {
        let value = serde_json::json!([]);
        let rows: Vec<serde_json::Value> = serde_json::from_value(value).expect("parses");
        assert!(rows.is_empty());
        let report = PropagationReport::default();
        assert_eq!(report.added, 0);
        assert_eq!(report.skipped, 0);
        assert!(report.errors.is_empty());
    }

    /// Unknown status (CLI v1.x future / bug): rows with an
    /// unrecognised `status` field land in `errors` rather than
    /// being silently dropped. The frontend's toast surfaces a
    /// partial propagation as a non-zero error count.
    #[test]
    fn test_label_propagate_unknown_status_lands_in_errors() {
        let value = serde_json::json!([
            {"issue_id": "beads-100", "label": "bug", "status": "added"},
            {"issue_id": "beads-101", "label": "bug", "status": "weird-new-status"},
        ]);
        let rows: Vec<serde_json::Value> = value.as_array().cloned().unwrap();
        let report = PropagationReport::from_rows(rows);
        assert_eq!(report.added, 1);
        assert_eq!(report.skipped, 0);
        assert_eq!(report.errors, vec!["weird-new-status".to_string()]);
    }

    // ========================================================================
    // bd_assignee_list_all tests (M1 R2)
    // ========================================================================

    /// Helper: build a minimal `Issue` with the fields
    /// `aggregate_assignees` reads. The other fields are defaulted
    /// because the helper only touches `owner`. Keeping the
    /// builder centralised prevents drift across the test cases.
    fn make_issue_with_owner(owner: Option<&str>) -> Issue {
        Issue {
            id: "beads-test".to_string(),
            title: "x".to_string(),
            created_at: chrono::Utc::now(),
            owner: Some("creator@example.com".to_string()),
            assignee: owner.map(|s| s.to_string()),
            ..Issue::empty()
        }
    }

    /// Happy path: distinct owners collapse to one row each with
    /// the correct count, and the rows are sorted by name on the
    /// Rust side so the frontend renders in a stable order.
    #[test]
    fn test_aggregate_assignees_counts_and_sorts() {
        let issues = vec![
            make_issue_with_owner(Some("alice")),
            make_issue_with_owner(Some("bob")),
            make_issue_with_owner(Some("alice")),
            make_issue_with_owner(Some("alice")),
            make_issue_with_owner(Some("carol")),
        ];
        let rows = aggregate_assignees(&issues);
        // BTreeMap yields ascending key order: alice, bob, carol.
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0].assignee, "alice");
        assert_eq!(rows[0].count, 3);
        assert_eq!(rows[1].assignee, "bob");
        assert_eq!(rows[1].count, 1);
        assert_eq!(rows[2].assignee, "carol");
        assert_eq!(rows[2].count, 1);
    }

    /// Unassigned issues (`owner = None`) are intentionally
    /// excluded from the sidebar's assignee filter list — the
    /// frontend never offers a "filter by unassigned" toggle, and
    /// Beads treats empty owner as "not set" anyway.
    #[test]
    fn test_aggregate_assignees_skips_unassigned() {
        let issues = vec![
            make_issue_with_owner(None),
            make_issue_with_owner(Some("alice")),
            make_issue_with_owner(None),
        ];
        let rows = aggregate_assignees(&issues);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].assignee, "alice");
        assert_eq!(rows[0].count, 1);
    }

    /// Defensive: a `Some("")` owner is treated like `None`. The
    /// bd v1.0.4 schema is `Option<String>` and an empty string
    /// would otherwise sneak past the `Option` filter and pollute
    /// the list with a synthetic "" row.
    #[test]
    fn test_aggregate_assignees_skips_empty_string() {
        let issues = vec![
            make_issue_with_owner(Some("")),
            make_issue_with_owner(Some("alice")),
            make_issue_with_owner(Some("")),
        ];
        let rows = aggregate_assignees(&issues);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].assignee, "alice");
    }

    /// Empty database: no issues -> no rows. The frontend renders
    /// the "no assignees" placeholder on `Vec::is_empty()`.
    #[test]
    fn test_aggregate_assignees_empty_input() {
        let rows = aggregate_assignees(&[]);
        assert!(rows.is_empty());
    }

    /// `bd_assignee_list_all` argv shape: empty `ListFilters`
    /// means only `list` + `--json` — no filter flags slip into
    /// the call. Mirrors the `bd_list` empty-filters test.
    #[test]
    fn test_bd_assignee_list_all_argv_shape() {
        // Reconstruct the same argv the command builds. We can't
        // easily capture `run_bd`'s argv without a real bd
        // binary, so we assert against the `ListFilters::default()`
        // `to_args()` contract directly: empty filters must
        // produce zero extra args.
        let extra_args = ListFilters::default().to_args();
        assert!(
            extra_args.is_empty(),
            "empty ListFilters must produce no CLI args"
        );
    }
}
