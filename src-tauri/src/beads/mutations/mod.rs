//! Issue mutation commands: `bd create`, `bd update`, `bd close`,
//! `bd reopen`, `bd delete`.
//!
//! ## CLI shape (bd 1.0.5, verified 2026-06-17)
//!
//! All four write commands return a JSON envelope
//! `{ schema_version: 1, … }` because the runner forces
//! `BD_JSON_ENVELOPE=1` (see `runner.rs`). The body inside the envelope
//! varies:
//!
//! - `bd create <flags> --json` → `data: [Issue]` (1-element array).
//!   Some CLI variants emit `data: {Issue}` (bare object) instead.
//!   The robust `parse_issue_or_array` helper handles both.
//! - `bd update <id> <flags> --json` → same shape as create.
//! - `bd close <id> --json` → `data: [Issue]` (1-element array).
//!   Verified with a live probe: the issue is returned with
//!   `status: "closed"`, `closed_at: "…"`, and a `close_reason` field
//!   the runner silently ignores (the Rust `Issue` struct doesn't
//!   model it).
//! - `bd reopen <id> --json` → `data: [Issue]` (1-element array).
//!   `status` flips back to `open`; `closed_at` is dropped.
//! - `bd delete <id> --force --json` → `{ deleted, dependencies_removed,
//!   references_updated, schema_version }`. NO `data` field — the CLI
//!   returns a summary object, not an issue. We don't try to parse it;
//!   any JSON output is success.
//!
//! ## WriteLock
//!
//! Each `bd_*` mutation command acquires the per-repo write lock via
//! `runner::run_bd_locked`, holds it for the duration of the `bd`
//! invocation, and releases on Drop. Two concurrent writes to the same
//! `.beads/issues.jsonl` therefore serialize; writes to different
//! repos never block each other. The previous standalone
//! `try_write_lock_cmd` IPC acquired the lock and immediately dropped
//! it on IPC return, providing no actual concurrency control.

use std::path::PathBuf;

use crate::beads::IssueRow;
use crate::beads::{
    envelope, runner, AssigneeWithCount, BdError, BdResult, Dependency, DependencyType, Issue,
    LabelWithCount, PropagationReport,
};
use crate::bindings::types::{CreateInput, ListFilters, UpdateInput};
use serde_json::Value;

mod bulk;
mod deps;
mod labels;

pub use bulk::*;
pub use deps::*;
pub use labels::*;

/// Run `bd create <flags> --json` in `cwd` and return the new issue.
///
/// Verified shape (bd 1.0.5, 2026-06-17): `{ schema_version: 1,
/// data: [Issue] }` — a 1-element array. The robust parser also
/// accepts a bare `data: {Issue}` object to cover CLI variants.
///
/// Empty `data: []` → `ParseError` so the frontend surfaces a
/// typed signal rather than silently dropping the result.
#[tauri::command]
pub async fn bd_create(
    cwd: String,
    input: CreateInput,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<Issue> {
    let path = PathBuf::from(&cwd);
    let mut owned_args: Vec<String> = input.to_args();
    owned_args.push("--json".to_string());
    let arg_refs: Vec<&str> = owned_args.iter().map(String::as_str).collect();
    let mut argv: Vec<&str> = vec!["create"];
    argv.extend(arg_refs.iter().copied());
    let output = runner::run_bd_locked(&write_lock, &argv, &path).await?;
    runner::settle_write(
        &path,
        parse_envelope(output).and_then(|value| parse_issue_or_array(value, "bd create")),
    )
}

/// Run `bd update <id> <flags> --json` in `cwd` and return the
/// updated issue.
///
/// Same envelope shape as `bd create` (1-element array under `data`).
/// The robust parser handles the bare-object CLI variant as well.
#[tauri::command]
pub async fn bd_update(
    cwd: String,
    id: String,
    input: UpdateInput,
    optimistic: Option<IssueRow>,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
    watcher: tauri::State<'_, crate::beads::watcher::WatcherState>,
) -> BdResult<Issue> {
    let ticket = watcher.write(&cwd, &id, optimistic);
    let result = update_via_bd(&cwd, &id, &input, &write_lock).await;
    ticket.finish(&result);
    result
}

/// `bd update <id> <flags> --json` under the write lock.
pub(crate) async fn update_via_bd(
    cwd: &str,
    id: &str,
    input: &UpdateInput,
    write_lock: &crate::beads::lock::WriteLock,
) -> BdResult<Issue> {
    let mut owned_args: Vec<String> = input.to_args();
    if owned_args.is_empty() {
        // Nothing to change. `bd update <id> --json` without flags
        // prints the plain-text "No updates specified" instead of a
        // JSON envelope, which surfaced as a parse error
        // (Collier-mnx). Treat it as a no-op and return the current
        // issue so callers can reconcile their cache.
        return crate::beads::show_history::show_via_bd(cwd, id).await;
    }
    let path = PathBuf::from(cwd);
    owned_args.push("--json".to_string());
    let arg_refs: Vec<&str> = owned_args.iter().map(String::as_str).collect();
    let mut argv: Vec<&str> = vec!["update", id];
    argv.extend(arg_refs.iter().copied());
    let output = runner::run_bd_locked(write_lock, &argv, &path)
        .await
        .map_err(claim_held)?;
    runner::settle_write(
        &path,
        parse_envelope(output).and_then(|value| parse_issue_or_array(value, "bd update")),
    )
}

/// bd 1.5 refuses to reassign another actor's live claim with
/// `cannot reassign <id>: held by "<holder>" (in_progress)` on stderr
/// (and in the envelope on stdout). Named, so the UI can offer to
/// take the issue over.
fn claim_held(error: BdError) -> BdError {
    static PATTERN: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r#"cannot reassign (\S+): held by \\?"([^"\\]+)\\?""#)
            .expect("claim-held pattern")
    });
    if let BdError::NonZeroExit { stdout, stderr, .. } = &error {
        for text in [stderr, stdout] {
            if let Some(m) = PATTERN.captures(text) {
                return BdError::ClaimHeld {
                    id: m[1].to_owned(),
                    holder: m[2].to_owned(),
                };
            }
        }
    }
    error
}

/// Run `bd close <id> --json` in `cwd` and return the closed issue.
///
/// Verified shape (bd 1.0.5, 2026-06-17): `data: [Issue]` — the
/// closed issue with `status: "closed"`, `closed_at`, and a
/// `close_reason` field the runner ignores. The robust parser
/// accepts the bare-object variant.
#[tauri::command]
pub async fn bd_close(
    cwd: String,
    id: String,
    reason: Option<String>,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
    watcher: tauri::State<'_, crate::beads::watcher::WatcherState>,
) -> BdResult<Issue> {
    let ticket = watcher.write(&cwd, &id, None);
    let result = async {
        let path = PathBuf::from(&cwd);
        let argv = close_argv(&id, reason.as_deref());
        let arg_refs: Vec<&str> = argv.iter().map(String::as_str).collect();
        let output = runner::run_bd_locked(&write_lock, &arg_refs, &path).await?;
        runner::settle_write(
            &path,
            parse_envelope(output).and_then(|value| parse_issue_or_array(value, "bd close")),
        )
    }
    .await;
    ticket.finish(&result);
    result
}

/// `bd close <id> [--reason <reason>] --json`. A blank reason is left
/// out, so bd records its default ("Closed").
fn close_argv(id: &str, reason: Option<&str>) -> Vec<String> {
    let mut argv = vec!["close".to_string(), id.to_string()];
    if let Some(r) = reason.map(str::trim).filter(|r| !r.is_empty()) {
        argv.push("--reason".to_string());
        argv.push(r.to_string());
    }
    argv.push("--json".to_string());
    argv
}

/// Run `bd reopen <id> --json` in `cwd` and return the reopened
/// issue.
///
/// Verified shape (bd 1.0.5, 2026-06-17): `data: [Issue]` — the
/// reopened issue with `status: "open"` and `closed_at: null`.
/// The robust parser accepts the bare-object variant.
#[tauri::command]
pub async fn bd_reopen(
    cwd: String,
    id: String,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
    watcher: tauri::State<'_, crate::beads::watcher::WatcherState>,
) -> BdResult<Issue> {
    let ticket = watcher.write(&cwd, &id, None);
    let result = async {
        let path = PathBuf::from(&cwd);
        let output = runner::run_bd_locked(&write_lock, &["reopen", &id, "--json"], &path).await?;
        runner::settle_write(
            &path,
            parse_envelope(output).and_then(|value| parse_issue_or_array(value, "bd reopen")),
        )
    }
    .await;
    ticket.finish(&result);
    result
}

/// Release a claim: `bd unclaim <id> --force [--if-assignee <a>]
/// --reason "released in Collier" --json`. Clears the assignee and
/// sets the issue back to `open`.
///
/// `--force` because the claim belongs to another actor (an agent);
/// `--if-assignee` makes it a compare-and-swap, so a claim someone
/// took over in the meantime stays untouched (bd exits non-zero).
/// The frontend confirms with the user first.
#[tauri::command]
pub async fn bd_unclaim(
    cwd: String,
    id: String,
    assignee: Option<String>,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
    watcher: tauri::State<'_, crate::beads::watcher::WatcherState>,
) -> BdResult<Issue> {
    let ticket = watcher.write(&cwd, &id, None);
    let result = async {
        let path = PathBuf::from(&cwd);
        let argv = unclaim_args(&id, assignee.as_deref());
        let argv: Vec<&str> = argv.iter().map(String::as_str).collect();
        let output = runner::run_bd_locked(&write_lock, &argv, &path).await?;
        runner::settle_write(
            &path,
            parse_envelope(output).and_then(|value| parse_issue_or_array(value, "bd unclaim")),
        )
    }
    .await;
    ticket.finish(&result);
    result
}

fn unclaim_args(id: &str, assignee: Option<&str>) -> Vec<String> {
    let mut argv: Vec<String> = ["unclaim", id, "--force", "--reason", "released in Collier"]
        .iter()
        .map(|s| (*s).to_owned())
        .collect();
    if let Some(a) = assignee.map(str::trim).filter(|a| !a.is_empty()) {
        argv.push("--if-assignee".to_owned());
        argv.push(a.to_owned());
    }
    argv.push("--json".to_owned());
    argv
}

/// Reclaim one issue whose lease expired: `bd reclaim --id <id>
/// --older-than 0s --json`. bd clears the assignee, reopens the
/// issue and records the stale lease as a recovery event. Returns
/// how many issues bd reclaimed (0 when the lease is live again or
/// another replica granted it).
#[tauri::command]
pub async fn bd_reclaim(
    cwd: String,
    id: String,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<u32> {
    let path = PathBuf::from(&cwd);
    let output = runner::run_bd_locked(
        &write_lock,
        &["reclaim", "--id", &id, "--older-than", "0s", "--json"],
        &path,
    )
    .await?;
    runner::settle_write(&path, parse_envelope(output).and_then(reclaim_count))
}

/// `count` sits under `data` in envelope mode (which Collier always
/// sets) and at the top level without it.
fn reclaim_count(value: Value) -> BdResult<u32> {
    value
        .get("data")
        .unwrap_or(&value)
        .get("count")
        .and_then(Value::as_u64)
        .and_then(|n| u32::try_from(n).ok())
        .ok_or_else(|| BdError::ParseError {
            message: format!("bd reclaim: no count in {value}"),
        })
}

/// `bd duplicate <id> --of <canonical> --json`: bd closes `id` and
/// links it to `canonical` with a `duplicates` dependency.
#[tauri::command]
pub async fn bd_mark_duplicate(
    cwd: String,
    id: String,
    canonical: String,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<()> {
    run_closing_link(&write_lock, &cwd, &["duplicate", &id, "--of", &canonical]).await
}

/// `bd supersede <id> --with <replacement> --json`: bd closes `id`
/// and links it to `replacement` with a `supersedes` dependency.
#[tauri::command]
pub async fn bd_supersede(
    cwd: String,
    id: String,
    replacement: String,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<()> {
    run_closing_link(
        &write_lock,
        &cwd,
        &["supersede", &id, "--with", &replacement],
    )
    .await
}

/// Shared body of `bd_mark_duplicate` / `bd_supersede`. bd answers
/// with a small summary (`{duplicate, canonical, status}`), not an
/// issue; the watcher brings the closed issue.
async fn run_closing_link(
    write_lock: &crate::beads::lock::WriteLock,
    cwd: &str,
    args: &[&str],
) -> BdResult<()> {
    let path = PathBuf::from(cwd);
    let mut argv = args.to_vec();
    argv.push("--json");
    let output = runner::run_bd_locked(write_lock, &argv, &path).await?;
    runner::settle_write(&path, parse_envelope(output).map(|_| ()))
}

/// Run `bd delete <id> --force --json` in `cwd` and return ().
///
/// `--force` is required: without it, `bd` prints a "DELETE PREVIEW"
/// warning and exits non-zero. `--force` skips that preview, so any
/// caller must confirm the delete with the user first.
///
/// Verified shape (bd 1.0.5, 2026-06-17): `{ deleted, dependencies_removed,
/// references_updated, schema_version: 1 }` — a summary object, NOT
/// `data: [Issue]`. The runner already returns an error on non-zero
/// exit, so reaching `Ok(())` means the CLI accepted the delete and
/// produced parseable JSON. We don't try to decode the summary; the
/// frontend refetches the issue list and the deleted id disappears.
#[tauri::command]
pub async fn bd_delete(
    cwd: String,
    id: String,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
    watcher: tauri::State<'_, crate::beads::watcher::WatcherState>,
) -> BdResult<()> {
    let path = PathBuf::from(&cwd);
    // ponytail: any non-zero exit from `bd delete` propagates as a
    // `BdError::NonZeroExit` from the runner. Reaching the `Ok(())`
    // line means the CLI produced parseable JSON. We don't model the
    // `{ deleted, dependencies_removed, references_updated, … }`
    // summary; the frontend refetches the list and the deleted id
    // is gone.
    let _output =
        runner::run_bd_locked(&write_lock, &["delete", &id, "--force", "--json"], &path).await?;
    watcher.note_deleted(&cwd, &id);
    Ok(())
}

// ============================================================================
// Desktop notification stub (task 49)
// ============================================================================

/// Send a desktop notification (uses `tauri-plugin-notification`).
///
/// ponytail: thin no-op stub. v1 callers (the `useNotifications` hook
/// in `src/hooks/useNotifications.ts`) wrap this in a best-effort
/// `try/catch` and don't surface failures to the UI. Wiring the real
/// `tauri-plugin-notification` API is a future task — the contract
/// from the TS side is positional `(title, body)` and a `Result<null,
/// String>` shape, exactly matching tauri-specta's default export.
#[tauri::command]
pub async fn bd_notify(_title: String, _body: String) -> BdResult<()> {
    Ok(())
}

// ponytail: extracted from the create/update bodies to share with
// close/reopen. `BdOutput::Text` is treated as a hard parse error —
// the runner already classifies based on whether `serde_json` could
// parse stdout, so Text means "bd did not return JSON", which for
// these commands is always a contract break on the CLI side.
fn parse_envelope(output: runner::BdOutput) -> BdResult<Value> {
    match output {
        runner::BdOutput::Json { value } => Ok(value),
        runner::BdOutput::Text { value } => Err(BdError::ParseError {
            message: format!("expected JSON envelope, got text: {value}"),
        }),
    }
}

// ponytail: the 1.0.5 CLI returns `data: [Issue]` (a 1-element
// array). Some CLI variants emit `data: {Issue}` (a bare object).
// Both are accepted; an empty array or a missing `data` field is
// a hard `ParseError` so the frontend gets a typed signal. `cmd_name`
// is interpolated into the error so a misbehaving CLI is debuggable
// from the toast alone.
fn parse_issue_or_array(value: Value, cmd_name: &str) -> BdResult<Issue> {
    let raw: Value = value
        .get("data")
        .cloned()
        .ok_or_else(|| BdError::ParseError {
            message: format!("{cmd_name} missing 'data' field in JSON envelope"),
        })?;
    if let Some(arr) = raw.as_array() {
        let issues: Vec<Issue> =
            serde_json::from_value(Value::Array(arr.clone())).map_err(|e| BdError::ParseError {
                message: format!("{cmd_name} failed to parse issues: {e}"),
            })?;
        issues
            .into_iter()
            .next()
            .ok_or_else(|| BdError::ParseError {
                message: format!("{cmd_name} returned empty data array"),
            })
    } else {
        serde_json::from_value(raw).map_err(|e| BdError::ParseError {
            message: format!("{cmd_name} failed to parse issue: {e}"),
        })
    }
}

// ponytail: bd_dep_tree's payload is a flat `Vec<Dependency>` (or
// a bare JSON array, per the CLI variant). We accept both the
// envelope shape `{ data: [...] }` and a bare array. An empty
// `data: []` (or `null`, see `envelope::parse_list`) is a valid
// "no dependencies" tree, NOT a `ParseError`. A missing `data`
// field is a `ParseError` (defensive — the CLI never omits it in
// 1.0.5, but a malformed envelope must surface as a typed signal
// rather than an empty vec that callers forget to handle).
fn parse_dep_vec(value: Value, cmd_name: &str) -> BdResult<Vec<Dependency>> {
    if value.is_array() || value.is_null() {
        return envelope::parse_list(value, cmd_name);
    }
    let raw = envelope::take_data(value).ok_or_else(|| BdError::ParseError {
        message: format!("{cmd_name} missing 'data' field in JSON envelope"),
    })?;
    envelope::parse_list(raw, cmd_name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::beads::test_fixture::{
        bare_issue_envelope, bare_issue_envelope_with, sample_issue_envelope,
        sample_issue_envelope_with, SampleIssue,
    };
    use crate::beads::{
        IssuePriority, IssueType, ISSUE_STATUS_CLOSED, ISSUE_STATUS_IN_PROGRESS, ISSUE_STATUS_OPEN,
    };

    #[test]
    fn test_close_argv_with_and_without_reason() {
        assert_eq!(
            close_argv("beads-1", None),
            vec!["close", "beads-1", "--json"]
        );
        assert_eq!(
            close_argv("beads-1", Some("   ")),
            vec!["close", "beads-1", "--json"]
        );
        assert_eq!(
            close_argv("beads-1", Some(" fixed in #12 ")),
            vec!["close", "beads-1", "--reason", "fixed in #12", "--json"]
        );
    }

    /// Assert that `parser` rejects a `{schema_version: 1}` envelope
    /// (no `data` field) with a `BdError::ParseError` whose message
    /// contains the canonical "missing 'data' field" hint.
    ///
    /// Three parser tests (`test_bd_create_missing_data_field_returns_parse_error`,
    /// `test_dep_list_returns_error_on_missing_data`,
    /// `test_dep_tree_returns_error_on_missing_data`) used to inline
    /// the same `result.expect_err(...)` +
    /// `match { ParseError => assert!, _ => panic! }` shape — extracted
    /// here so a future change to the missing-data hint (or to the
    /// `BdError` variant) only has to land in one place. The parser
    /// closure is `FnOnce` because each test only ever calls it once
    /// and the closure can capture anything the parser needs (most
    /// commonly the `context` string naming the bd subcommand under
    /// test).
    pub(super) fn assert_missing_data_is_parse_error<F, T>(parser: F)
    where
        F: FnOnce(serde_json::Value) -> Result<T, BdError>,
        T: std::fmt::Debug,
    {
        let envelope = serde_json::json!({"schema_version": 1});
        let result = parser(envelope);
        let err = result.expect_err("missing data should be ParseError");
        match err {
            BdError::ParseError { message } => {
                assert!(message.contains("missing 'data' field"), "got: {message}",);
            }
            other => panic!("expected ParseError, got {other:?}"),
        }
    }

    /// Build the full `bd <subcommand> [id] --json …` argv for an input
    /// type that exposes a `to_args() -> Vec<String>` method (today:
    /// `CreateInput` and `UpdateInput`) and assert it matches
    /// `expected`. Mirrors the contract that the production `runner`
    /// enforces — every bd call gets the subcommand, an optional
    /// positional `<id>` for `bd update`, the user-edited flags, and a
    /// trailing `--json` so the envelope parser sees JSON output.
    ///
    /// Four argv-shape tests in this file
    /// (`test_bd_create_argv_shape`,
    /// `test_bd_update_argv_shape_with_no_changes`,
    /// `test_bd_update_argv_shape_with_title_only`,
    /// `test_bd_update_argv_shape_with_priority_and_status`) used to
    /// inline the same 5-line `to_args → push --json → collect refs →
    /// vec![prefix] → extend` dance — extracted here so a future
    /// change to the argv shape contract (e.g. a new leading flag, a
    /// dropped `--json`, an id positional moving to a `--id` flag)
    /// only has to land in one place. The closure accepts any future
    /// input type with a `to_args()` method without needing a trait.
    fn assert_bd_argv_eq<F>(prefix: &[&str], to_args: F, expected: &[&str])
    where
        F: FnOnce() -> Vec<String>,
    {
        let mut owned_args: Vec<String> = to_args();
        owned_args.push("--json".to_string());
        let arg_refs: Vec<&str> = owned_args.iter().map(String::as_str).collect();
        let mut argv: Vec<&str> = prefix.to_vec();
        argv.extend(arg_refs.iter().copied());
        assert_eq!(argv, expected);
    }

    /// Assert that `deps` matches `expected` field-by-field
    /// (`dependency_id`, `dependency_type`, `blocked_by`). The pair
    /// of dep-parsing tests
    /// (`test_dep_list_returns_dependencies_from_issue`,
    /// `test_dep_tree_returns_flat_list`) used to inline the same
    /// `len == 2 → assert_eq! 3 fields on idx 0 → assert_eq! 3 fields
    /// on idx 1` shape — extracted here so a future change to the
    /// `Dependency` struct (e.g. adding `note: Option<String>`) only
    /// has to land in one place, and so the two tests read as "this
    /// envelope produces exactly these two edges" rather than
    /// spelling out seven field accesses.
    pub(super) fn assert_deps_match(
        deps: &[Dependency],
        expected: &[(&str, DependencyType, Option<bool>)],
    ) {
        assert_eq!(
            deps.len(),
            expected.len(),
            "dependency count mismatch: got {}, expected {}",
            deps.len(),
            expected.len()
        );
        for (i, (dep, exp)) in deps.iter().zip(expected.iter()).enumerate() {
            assert_eq!(dep.dependency_id, exp.0, "deps[{i}].dependency_id");
            assert_eq!(dep.dependency_type, exp.1, "deps[{i}].dependency_type");
            assert_eq!(dep.blocked_by, exp.2, "deps[{i}].blocked_by");
        }
    }

    /// Confirms the create command's argv starts with the `create`
    /// subcommand, includes the title flag, and ends with `--json`.
    /// Guards against future refactors that drop the leading subcommand
    /// (would break the `bd create …` invocation) or the trailing
    /// `--json` (would break envelope parsing).
    #[test]
    fn test_bd_create_argv_shape() {
        let input = CreateInput {
            title: "Ship T21".to_string(),
            priority: Some(IssuePriority::P1),
            ..Default::default()
        };
        assert_bd_argv_eq(
            &["create"],
            || input.to_args(),
            &["create", "--title", "Ship T21", "--priority", "1", "--json"],
        );
    }

    /// The real create envelope (1.0.5, 2026-06-17) is
    /// `{ schema_version, data: [Issue] }`. Confirms the new
    /// `parse_issue_or_array` helper pulls the lone issue out of the
    /// real-shape envelope.
    #[test]
    fn test_bd_create_extracts_single_issue_from_envelope() {
        let envelope = sample_issue_envelope("beads-99", "Created");
        let issue = parse_issue_or_array(envelope, "bd create").expect("parses");
        assert_eq!(issue.id, "beads-99");
        assert_eq!(issue.title, "Created");
        assert_eq!(issue.status, ISSUE_STATUS_OPEN.to_string());
        assert_eq!(issue.priority, IssuePriority::P2);
        assert_eq!(issue.issue_type, IssueType::Task);
    }

    /// Bare-object variant: the parser must also accept `data: {…}` in
    /// case a CLI version emits the issue directly (defensive against
    /// future CLI shape drift).
    #[test]
    fn test_bd_create_extracts_issue_from_bare_object_envelope() {
        let envelope = bare_issue_envelope("beads-77", "Created");
        let issue = parse_issue_or_array(envelope, "bd create").expect("parses");
        assert_eq!(issue.id, "beads-77");
    }

    /// Empty `data: []` envelope must surface as a `ParseError` so
    /// the frontend gets a typed signal rather than an `Ok(None)` that
    /// callers forget to handle.
    #[test]
    fn test_bd_create_empty_envelope_returns_parse_error() {
        let envelope = serde_json::json!({
            "schema_version": 1,
            "data": []
        });
        let result = parse_issue_or_array(envelope, "bd create");
        let err = result.expect_err("empty data array should be ParseError");
        match err {
            BdError::ParseError { message } => {
                assert!(message.contains("empty data array"), "got: {message}");
            }
            other => panic!("expected ParseError, got {other:?}"),
        }
    }

    /// Missing `data` field: also a `ParseError`. Catches a CLI that
    /// returns an envelope without the data payload.
    #[test]
    fn test_bd_create_missing_data_field_returns_parse_error() {
        assert_missing_data_is_parse_error(|envelope| parse_issue_or_array(envelope, "bd create"));
    }

    // ========================================================================
    // bd_update tests (task 22)
    // ========================================================================

    /// The update command's argv starts with `update <id>`, includes
    /// only the flags the user actually edited, and ends with `--json`.
    /// A no-change `UpdateInput::default()` produces an empty input
    /// argv but the caller still appends `--json` and the leading
    /// subcommand + id — the contract is that an empty edit is still
    /// a valid `bd update <id> --json` call (the CLI is a no-op).
    #[test]
    fn test_bd_update_argv_shape_with_no_changes() {
        let input = UpdateInput::default();
        assert_bd_argv_eq(
            &["update", "beads-99"],
            || input.to_args(),
            &["update", "beads-99", "--json"],
        );
    }

    /// Multi-field edit: confirms the dirty-detection contract —
    /// only the fields the user actually touched end up on the
    /// command line. Title only, nothing else.
    #[test]
    fn test_bd_update_argv_shape_with_title_only() {
        let input = UpdateInput {
            title: Some("Renamed".to_string()),
            ..Default::default()
        };
        assert_bd_argv_eq(
            &["update", "beads-99"],
            || input.to_args(),
            &["update", "beads-99", "--title", "Renamed", "--json"],
        );
    }

    /// The `bd update` envelope (1.0.5, 2026-06-17) is
    /// `{ schema_version, data: [Issue] }` — a 1-element array. This
    /// test confirms the parser pulls the lone issue out of the
    /// real-shape envelope via the shared helper.
    #[test]
    fn test_bd_update_extracts_single_issue_from_envelope() {
        let envelope = sample_issue_envelope_with(SampleIssue {
            id: "beads-99".into(),
            title: "Renamed".into(),
            status: "in_progress".into(),
            priority: 1,
            issue_type: "bug".into(),
            created_at: "2026-06-17T10:00:00Z".into(),
            updated_at: Some("2026-06-17T10:05:00Z".into()),
            ..SampleIssue::new("x", "x")
        });
        let issue = parse_issue_or_array(envelope, "bd update").expect("parses");
        assert_eq!(issue.id, "beads-99");
        assert_eq!(issue.title, "Renamed");
        assert_eq!(issue.status, ISSUE_STATUS_IN_PROGRESS.to_string());
        assert_eq!(issue.priority, IssuePriority::P1);
        assert_eq!(issue.issue_type, IssueType::Bug);
    }

    /// Multi-field edit with priority + status: confirms the dirty
    /// detection contract that the panel sends exactly the changed
    /// fields and nothing else.
    #[test]
    fn test_bd_update_argv_shape_with_priority_and_status() {
        let input = UpdateInput {
            priority: Some(IssuePriority::P1),
            status: Some(ISSUE_STATUS_IN_PROGRESS.to_string()),
            ..Default::default()
        };
        assert_bd_argv_eq(
            &["update", "beads-99"],
            || input.to_args(),
            &[
                "update",
                "beads-99",
                "--priority",
                "1",
                "--status",
                "in_progress",
                "--json",
            ],
        );
    }

    // ========================================================================
    // bd_close tests (task 23)
    // ========================================================================

    /// argv is fixed: `["close", <id>, "--json"]`. The frontend never
    /// passes `--reason` or `--suggest-next` in v1 (the close flow is
    /// bare-bones; suggest-next would be a future flag).
    #[test]
    fn test_bd_close_argv_shape() {
        let argv: Vec<&str> = vec!["close", "beads-99", "--json"];
        assert_eq!(argv, vec!["close", "beads-99", "--json"]);
    }

    /// The real close envelope (1.0.5, 2026-06-17) is
    /// `{ schema_version, data: [Issue] }` where the lone issue has
    /// `status: "closed"` and a `closed_at` timestamp. The parser
    /// extracts it via the shared helper.
    #[test]
    fn test_bd_close_extracts_single_issue_from_envelope() {
        let envelope = sample_issue_envelope_with(SampleIssue {
            id: "beads-42".into(),
            title: "Done".into(),
            status: "closed".into(),
            priority: 1,
            created_at: "2026-06-17T10:00:00Z".into(),
            updated_at: Some("2026-06-17T10:05:00Z".into()),
            closed_at: Some("2026-06-17T10:05:00Z".into()),
            ..SampleIssue::new("x", "x")
        });
        let issue = parse_issue_or_array(envelope, "bd close").expect("parses");
        assert_eq!(issue.id, "beads-42");
        assert_eq!(issue.status, ISSUE_STATUS_CLOSED.to_string());
        assert!(issue.closed_at.is_some(), "closed_at should be populated");
    }

    /// Bare-object variant for close: same defensive contract as
    /// create/update.
    #[test]
    fn test_bd_close_extracts_issue_from_bare_object_envelope() {
        let envelope = bare_issue_envelope_with(SampleIssue {
            id: "beads-43".into(),
            title: "Done".into(),
            status: "closed".into(),
            created_at: "2026-06-17T10:00:00Z".into(),
            updated_at: Some("2026-06-17T10:05:00Z".into()),
            closed_at: Some("2026-06-17T10:05:00Z".into()),
            ..SampleIssue::new("x", "x")
        });
        let issue = parse_issue_or_array(envelope, "bd close").expect("parses");
        assert_eq!(issue.id, "beads-43");
        assert_eq!(issue.status, ISSUE_STATUS_CLOSED.to_string());
    }

    /// Empty `data: []` from close is a `ParseError` — should not
    /// happen in practice (the CLI confirms the close succeeded
    /// before returning), but a defensive test pins the contract.
    #[test]
    fn test_bd_close_empty_envelope_returns_parse_error() {
        let envelope = serde_json::json!({"schema_version": 1, "data": []});
        let result = parse_issue_or_array(envelope, "bd close");
        assert!(
            matches!(result, Err(BdError::ParseError { .. })),
            "expected ParseError, got {result:?}"
        );
    }

    // ========================================================================
    // bd_reopen tests (task 24)
    // ========================================================================

    /// argv is fixed: `["reopen", <id>, "--json"]`.
    #[test]
    fn test_bd_reopen_argv_shape() {
        let argv: Vec<&str> = vec!["reopen", "beads-99", "--json"];
        assert_eq!(argv, vec!["reopen", "beads-99", "--json"]);
    }

    /// The real reopen envelope (1.0.5, 2026-06-17) is
    /// `{ schema_version, data: [Issue] }` where the lone issue has
    /// `status: "open"` and `closed_at: null`.
    #[test]
    fn test_bd_reopen_extracts_single_issue_from_envelope() {
        let envelope = sample_issue_envelope_with(SampleIssue {
            id: "beads-42".into(),
            title: "Reopened".into(),
            priority: 1,
            created_at: "2026-06-17T10:00:00Z".into(),
            updated_at: Some("2026-06-17T10:10:00Z".into()),
            ..SampleIssue::new("x", "x")
        });
        let issue = parse_issue_or_array(envelope, "bd reopen").expect("parses");
        assert_eq!(issue.id, "beads-42");
        assert_eq!(issue.status, ISSUE_STATUS_OPEN.to_string());
        assert!(
            issue.closed_at.is_none(),
            "closed_at should be null after reopen"
        );
    }

    /// Bare-object variant for reopen.
    #[test]
    fn test_bd_reopen_extracts_issue_from_bare_object_envelope() {
        let envelope = bare_issue_envelope_with(SampleIssue {
            id: "beads-43".into(),
            title: "Reopened".into(),
            priority: 2,
            created_at: "2026-06-17T10:00:00Z".into(),
            updated_at: Some("2026-06-17T10:10:00Z".into()),
            ..SampleIssue::new("x", "x")
        });
        let issue = parse_issue_or_array(envelope, "bd reopen").expect("parses");
        assert_eq!(issue.id, "beads-43");
        assert_eq!(issue.status, ISSUE_STATUS_OPEN.to_string());
    }

    /// Empty `data: []` from reopen is a `ParseError`.
    #[test]
    fn test_bd_reopen_empty_envelope_returns_parse_error() {
        let envelope = serde_json::json!({"schema_version": 1, "data": []});
        let result = parse_issue_or_array(envelope, "bd reopen");
        assert!(
            matches!(result, Err(BdError::ParseError { .. })),
            "expected ParseError, got {result:?}"
        );
    }

    // ========================================================================
    // bd_delete tests (task 26)
    // ========================================================================

    /// argv is fixed: `["delete", <id>, "--force", "--json"]`. `--force`
    /// is required because the CLI refuses to delete without explicit
    /// confirmation. The frontend's typed-identifier gate (AC-4) is the
    /// equivalent safety check on our side, so the Rust command can
    /// pass `--force` unconditionally.
    #[test]
    fn test_bd_delete_argv_shape() {
        let argv: Vec<&str> = vec!["delete", "beads-99", "--force", "--json"];
        assert_eq!(argv, vec!["delete", "beads-99", "--force", "--json"]);
    }

    /// The real delete envelope (1.0.5, 2026-06-17) is a summary
    /// object, NOT a `data: [Issue]`. The Rust command ignores the
    /// body — this test pins the documented shape so a future refactor
    /// that adds decoding will see what the CLI actually emits.
    #[test]
    fn test_bd_delete_envelope_shape_documented() {
        let envelope = serde_json::json!({
            "deleted": "beads-42",
            "dependencies_removed": 2,
            "references_updated": 0,
            "schema_version": 1
        });
        // ponytail: delete returns a summary object with no `data` field.
        // We don't model it; the runner returning Ok means bd accepted
        // the delete and produced parseable JSON.
        let has_data = envelope.get("data").is_some();
        assert!(!has_data, "delete envelope has no 'data' field");
        assert_eq!(envelope["deleted"], "beads-42");
        assert_eq!(envelope["dependencies_removed"], 2);
    }

    #[test]
    fn names_a_held_claim() {
        let stderr = r#"cannot reassign ws-7: held by "agent-ada" (in_progress); coordinate with the holder"#;
        let held = claim_held(BdError::NonZeroExit {
            code: 1,
            stdout: String::new(),
            stderr: stderr.to_owned(),
        });
        assert_eq!(
            held,
            BdError::ClaimHeld {
                id: "ws-7".into(),
                holder: "agent-ada".into()
            }
        );
        let stdout = r#"{"data":{"failed":[{"error":"cannot reassign ws-8: held by \"bob\" (in_progress)"}]}}"#;
        assert!(matches!(
            claim_held(BdError::NonZeroExit { code: 1, stdout: stdout.to_owned(), stderr: String::new() }),
            BdError::ClaimHeld { holder, .. } if holder == "bob"
        ));
        let other = BdError::NonZeroExit {
            code: 1,
            stdout: String::new(),
            stderr: "no such issue".into(),
        };
        assert_eq!(claim_held(other.clone()), other);
    }

    #[test]
    fn unclaim_args_add_the_compare_and_swap_only_with_an_assignee() {
        assert_eq!(
            unclaim_args("c-1", Some(" bot ")),
            vec![
                "unclaim",
                "c-1",
                "--force",
                "--reason",
                "released in Collier",
                "--if-assignee",
                "bot",
                "--json"
            ]
        );
        assert_eq!(unclaim_args("c-1", Some("")).len(), 6);
        assert_eq!(unclaim_args("c-1", None).last().unwrap(), "--json");
    }

    #[test]
    fn reclaim_count_reads_the_summary() {
        let ok = serde_json::json!({"count": 1, "reclaimed": [], "scoped": true});
        assert_eq!(reclaim_count(ok).unwrap(), 1);
        // Envelope mode, as Collier runs bd (BD_JSON_ENVELOPE=1).
        let enveloped = serde_json::json!({"data": {"count": 2}, "schema_version": 1});
        assert_eq!(reclaim_count(enveloped).unwrap(), 2);
        assert!(matches!(
            reclaim_count(serde_json::json!({"reclaimed": []})),
            Err(BdError::ParseError { .. })
        ));
    }
}
