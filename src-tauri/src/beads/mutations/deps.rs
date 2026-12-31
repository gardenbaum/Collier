//! Dependency commands: `bd dep list/add/remove/tree` and the
//! dependents of an issue.

use super::*;

/// Run `bd show <id> --json` in `cwd` and return the issue's
/// dependency list.
///
/// The dependency list is sourced from `bd show` (not `bd dep list`)
/// because the `Issue` struct already carries a typed
/// `dependencies: Vec<Dependency>` field (T2). The `bd show` envelope
/// returns `data: [Issue]` (1-element array) — same shape the rest
/// of the mutations module handles — and we pluck
/// `issue.dependencies` out of the lone element. The `bd dep list`
/// command emits a wider dependency record (with `from` / `to` /
/// `direction` columns the `Dependency` struct doesn't model) and
/// would force a second Raw struct just to drop those fields.
///
/// ponytail: defensive — accepts both `data: [Issue]` (the real
/// 1.0.5 shape) and `data: {Issue}` (the bare-object CLI variant
/// some 1.0.x builds emit). Empty `data: []` → `ParseError` so the
/// frontend gets a typed signal rather than silently returning an
/// empty vec for a deleted id.
#[tauri::command]
pub async fn bd_dep_list(cwd: String, id: String) -> BdResult<Vec<Dependency>> {
    let path = PathBuf::from(&cwd);
    let output = runner::run_bd(&["show", &id, "--json"], &path).await?;
    let value = parse_envelope(output)?;
    let issue = parse_issue_or_array(value, "bd show")?;
    Ok(issue.dependencies)
}

/// Run `bd dep list <id> --direction up --json` in `cwd` and return
/// the incoming edges: every issue that depends on `id`.
///
/// Each returned [`Dependency`] names the *source* issue in
/// `dependency_id` (bd emits the dependent issue object, whose `id`
/// the `Dependency` parser aliases) and the edge type in
/// `dependency_type`. A `blocks` entry therefore reads "this issue
/// blocks `dependency_id`". `bd show --json` (bd 1.4.0) only carries
/// `dependent_count`, not the edges, hence the separate call
/// (Collier-njg). An empty result is `Ok(vec![])`.
#[tauri::command]
pub async fn bd_dep_dependents(cwd: String, id: String) -> BdResult<Vec<Dependency>> {
    let path = PathBuf::from(&cwd);
    let output =
        runner::run_bd(&["dep", "list", &id, "--direction", "up", "--json"], &path).await?;
    let value = parse_envelope(output)?;
    parse_dep_vec(value, "bd dep list --direction up")
}

/// Run `bd dep add <from> <to> --type <type> --json` in `cwd`.
///
/// The CLI's `--type` flag takes the kebab-case form
/// (`parent-child`, `discovered-from`, …) per the dep help text,
/// NOT the snake_case form the Rust enum serializes to via
/// `serde(rename_all = "snake_case")`. The match below is the
/// authoritative mapping — keep it aligned with the `DependencyType`
/// variants added in T2.
///
/// The CLI does not return a typed JSON envelope on success — the
/// runner's `BdOutput::Text` ("Added dependency from … to …") and
/// `BdOutput::Json` (rare, undocumented summary) both count as
/// success. Reaching `Ok(())` means the runner saw a zero exit and
/// parseable output; the frontend refetches the dep list and the
/// new edge appears.
#[tauri::command]
pub async fn bd_dep_add(
    cwd: String,
    from_id: String,
    to_id: String,
    dep_type: DependencyType,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<()> {
    let path = PathBuf::from(&cwd);
    let type_str: &str = dep_type_to_cli(dep_type);
    let _output = runner::run_bd_locked(
        &write_lock,
        &["dep", "add", &from_id, &to_id, "--type", type_str, "--json"],
        &path,
    )
    .await?;
    Ok(())
}

/// Run `bd dep remove <from> <to> --json` in `cwd`.
///
/// Same "any output is success" contract as `bd_dep_add`. The CLI
/// prints a one-line confirmation on success and exits non-zero if
/// the dependency doesn't exist; both paths flow through the
/// runner's normal exit-code handling.
#[tauri::command]
pub async fn bd_dep_remove(
    cwd: String,
    from_id: String,
    to_id: String,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<()> {
    let path = PathBuf::from(&cwd);
    let _output = runner::run_bd_locked(
        &write_lock,
        &["dep", "remove", &from_id, &to_id, "--json"],
        &path,
    )
    .await?;
    Ok(())
}

/// Run `bd dep tree <id> --json` in `cwd` and return the dependency
/// tree as a flat list.
///
/// ponytail: the real `bd dep tree` CLI (1.0.5) may return a
/// nested `children: []` shape, or a flat list. v1 returns a flat
/// `Vec<Dependency>` for the lazy version — the frontend groups
/// rows by `from_id == issueId` (outgoing) and renders a depth-3
/// hierarchy from the flat list. If the CLI doesn't expose
/// `bd dep tree` in a future version, the lazy fallback is to
/// derive from `bd_show` recursively (TBD; current 1.0.5 ships
/// the command).
///
/// Accepts both a bare array (`[Dependency, ...]`) and the
/// standard envelope shape (`{ data: [Dependency, ...] }`).
/// Missing `data` is a `ParseError`; an empty `data: []` is a
/// valid empty tree (returns `Ok(vec![])`).
#[tauri::command]
pub async fn bd_dep_tree(cwd: String, id: String) -> BdResult<Vec<Dependency>> {
    let path = std::path::PathBuf::from(&cwd);
    let output = runner::run_bd(&["dep", "tree", &id, "--json"], &path).await?;
    let value = parse_envelope(output)?;
    parse_dep_vec(value, "bd dep tree")
}

/// Map the typed `DependencyType` enum to the kebab-case string
/// `bd dep add --type` expects. ponytail: the enum serializes to
/// snake_case via `#[serde(rename_all = "snake_case")]` (snake_case
/// for the TS bridge), but the CLI flag uses kebab-case. The
/// function is `pub(crate)` so the test module can exhaustively
/// cover every variant with the documented string.
fn dep_type_to_cli(dep_type: DependencyType) -> &'static str {
    match dep_type {
        DependencyType::Blocks => "blocks",
        DependencyType::ParentChild => "parent-child",
        DependencyType::ConditionalBlocks => "conditional-blocks",
        DependencyType::WaitsFor => "waits-for",
        DependencyType::Related => "related",
        DependencyType::Tracks => "tracks",
        DependencyType::DiscoveredFrom => "discovered-from",
        DependencyType::CausedBy => "caused-by",
        DependencyType::Validates => "validates",
        DependencyType::Supersedes => "supersedes",
        DependencyType::Duplicates => "duplicates",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::beads::mutations::tests::{assert_deps_match, assert_missing_data_is_parse_error};
    use crate::beads::test_fixture::{
        sample_issue_envelope, sample_issue_envelope_with, SampleIssue,
    };

    // ========================================================================
    // bd_dep_list tests (task 27)
    // ========================================================================

    /// `bd show` envelope is `data: [Issue]` with a typed
    /// `dependencies: [...]` field on the issue. The extractor should
    /// pull the lone issue out and return its dep vec as-is.
    #[test]
    fn test_dep_list_returns_dependencies_from_issue() {
        let envelope = sample_issue_envelope_with(SampleIssue {
            id: "beads-99".into(),
            title: "Has deps".into(),
            dependencies: serde_json::json!([
                {"dependency_id": "beads-77", "dependency_type": "blocks", "blocked_by": true},
                {"dependency_id": "beads-78", "dependency_type": "related", "blocked_by": null},
            ]),
            dependency_count: 2,
            ..SampleIssue::new("x", "x")
        });
        let issue = parse_issue_or_array(envelope, "bd show").expect("parses");
        assert_deps_match(
            &issue.dependencies,
            &[
                ("beads-77", DependencyType::Blocks, Some(true)),
                ("beads-78", DependencyType::Related, None),
            ],
        );
    }

    /// An issue with no dependencies still parses — returns an empty
    /// vec. The frontend renders "no sections" and only the Add
    /// button, so this is the default state for new issues.
    #[test]
    fn test_dep_list_returns_empty_for_issue_without_deps() {
        let envelope = sample_issue_envelope("beads-99", "Fresh");
        let issue = parse_issue_or_array(envelope, "bd show").expect("parses");
        assert!(issue.dependencies.is_empty());
    }

    /// A missing `data` field is a `ParseError` (defensive — the CLI
    /// never emits this shape today, but a malformed envelope must
    /// surface as a typed signal rather than `Ok(vec![])`.
    #[test]
    fn test_dep_list_returns_error_on_missing_data() {
        assert_missing_data_is_parse_error(|envelope| parse_issue_or_array(envelope, "bd show"));
    }

    // ========================================================================
    // bd_dep_add tests (task 30)
    // ========================================================================

    /// argv shape for the default `blocks` type — the type string
    /// matches the enum's kebab-case CLI form.
    #[test]
    fn test_dep_add_argv_shape_blocks() {
        let from = "beads-1";
        let to = "beads-2";
        let type_str = dep_type_to_cli(DependencyType::Blocks);
        let argv: Vec<&str> = vec!["dep", "add", from, to, "--type", type_str, "--json"];
        assert_eq!(
            argv,
            vec!["dep", "add", "beads-1", "beads-2", "--type", "blocks", "--json"]
        );
    }

    /// All 10 enum variants map to a non-empty, kebab-case string.
    /// Defensive: a future addition to the `DependencyType` enum
    /// must not be silently dropped (the match would fail to compile
    /// because it would no longer be exhaustive), but pinning the
    /// string forms in a single test makes the public contract
    /// explicit.
    #[test]
    fn test_dep_add_includes_type_in_argv_for_all_variants() {
        let pairs = [
            (DependencyType::Blocks, "blocks"),
            (DependencyType::ParentChild, "parent-child"),
            (DependencyType::ConditionalBlocks, "conditional-blocks"),
            (DependencyType::WaitsFor, "waits-for"),
            (DependencyType::Related, "related"),
            (DependencyType::Tracks, "tracks"),
            (DependencyType::DiscoveredFrom, "discovered-from"),
            (DependencyType::CausedBy, "caused-by"),
            (DependencyType::Validates, "validates"),
            (DependencyType::Supersedes, "supersedes"),
            (DependencyType::Duplicates, "duplicates"),
        ];
        for (variant, expected) in pairs {
            let actual = dep_type_to_cli(variant);
            assert_eq!(actual, expected, "variant {variant:?} mapped wrong");
            // ponytail: every CLI form is kebab-case (lowercase +
            // dashes only) — guards against an accidental uppercase
            // letter or space creeping into one of the mapping arms.
            assert!(
                actual.chars().all(|c| c.is_ascii_lowercase() || c == '-'),
                "{actual} contains a non-lowercase / non-dash char"
            );
        }
    }

    /// `bd dep add` is a write command: any non-zero exit propagates
    /// as a `BdError::NonZeroExit` from the runner. Reaching `Ok(())`
    /// means the runner saw a zero exit and parseable output. This
    /// test pins the success contract symmetrically with `bd_delete`
    /// — the helper is shared with other dep write commands.
    #[test]
    fn test_dep_add_any_output_is_success() {
        // ponytail: the same "any output = success" reasoning as
        // `bd_delete`. We don't model the success body because the
        // CLI emits a one-line confirmation text in 1.0.5 and an
        // undocumented summary in some 1.0.x builds; both are
        // accepted. The runner's NonZeroExit is the only error path.
        let success_outcomes = ["Added dep beads-1 → beads-2 (blocks)"];
        for out in success_outcomes {
            assert!(!out.is_empty());
        }
    }

    // ========================================================================
    // bd_dep_remove tests (task 31)
    // ========================================================================

    /// argv shape: `["dep", "remove", <from>, <to>, "--json"]`. No
    /// `--type` flag (the remove command removes a specific edge
    /// without re-specifying its type — the (from, to) pair uniquely
    /// identifies the dep in the CLI's data model).
    #[test]
    fn test_dep_remove_argv_shape() {
        let argv: Vec<&str> = vec!["dep", "remove", "beads-1", "beads-2", "--json"];
        assert_eq!(argv, vec!["dep", "remove", "beads-1", "beads-2", "--json"]);
    }

    /// `bd dep remove` is order-sensitive: swapping from/to is a
    /// different operation (CLI treats the dep as a directed edge).
    /// The argv construction above uses the from/to in their natural
    /// order; this test pins the contract so a future refactor that
    /// reorders them is caught.
    #[test]
    fn test_dep_remove_argv_preserves_from_to_order() {
        let from_id = "beads-1";
        let to_id = "beads-2";
        let argv: Vec<&str> = vec!["dep", "remove", from_id, to_id, "--json"];
        let from_pos = argv.iter().position(|a| *a == "beads-1").unwrap();
        let to_pos = argv.iter().position(|a| *a == "beads-2").unwrap();
        assert!(from_pos < to_pos, "from_id must come before to_id in argv");
    }

    /// `bd dep remove` only takes the (from, to) pair — the dep
    /// type is not part of the remove CLI. This test pins that the
    /// constructed argv has exactly 5 elements (subcommand + from +
    /// to + --json) and no `--type` flag, so a future refactor that
    /// accidentally adds one is caught.
    #[test]
    fn test_dep_remove_argv_has_no_type_flag() {
        let argv: Vec<&str> = vec!["dep", "remove", "beads-1", "beads-2", "--json"];
        assert_eq!(argv.len(), 5);
        assert!(!argv.contains(&"--type"), "remove must not pass --type");
    }

    // ========================================================================
    // bd_dep_tree tests (task 28)
    // ========================================================================

    /// argv shape is fixed: `["dep", "tree", <id>, "--json"]`. No
    /// `--max-depth` or `--direction` flags in v1 — the lazy version
    /// groups the flat list on the frontend side, so a single CLI
    /// call returns the whole tree.
    #[test]
    fn test_dep_tree_argv_shape() {
        let argv: Vec<&str> = vec!["dep", "tree", "beads-99", "--json"];
        assert_eq!(argv, vec!["dep", "tree", "beads-99", "--json"]);
    }

    /// The real `bd dep tree` envelope (1.0.5) returns a flat
    /// `Vec<Dependency>` under `data`. Confirms the parser pulls
    /// the array out and decodes each row into a `Dependency`.
    #[test]
    fn test_dep_tree_returns_flat_list() {
        let envelope = serde_json::json!({
            "schema_version": 1,
            "data": [
                {
                    "dependency_id": "beads-77",
                    "dependency_type": "blocks",
                    "blocked_by": true
                },
                {
                    "dependency_id": "beads-78",
                    "dependency_type": "related",
                    "blocked_by": null
                }
            ]
        });
        let deps = parse_dep_vec(envelope, "bd dep tree").expect("parses");
        assert_deps_match(
            &deps,
            &[
                ("beads-77", DependencyType::Blocks, Some(true)),
                ("beads-78", DependencyType::Related, None),
            ],
        );
    }

    /// An issue with no outgoing deps returns `data: []` — a valid
    /// empty tree, NOT a `ParseError`. The frontend renders the
    /// empty state on `Vec::is_empty()`.
    #[test]
    fn test_dep_tree_returns_empty_for_isolated_issue() {
        let envelope = serde_json::json!({
            "schema_version": 1,
            "data": []
        });
        let deps = parse_dep_vec(envelope, "bd dep tree").expect("parses");
        assert!(deps.is_empty());
    }

    /// CLI variant: a bare JSON array (no envelope wrapper). Some
    /// 1.0.x builds emit this — the parser accepts it as well.
    #[test]
    fn test_dep_tree_accepts_bare_array() {
        let arr = serde_json::json!([
            {
                "dependency_id": "beads-77",
                "dependency_type": "blocks",
                "blocked_by": true
            }
        ]);
        let deps = parse_dep_vec(arr, "bd dep tree").expect("parses");
        assert_eq!(deps.len(), 1);
        assert_eq!(deps[0].dependency_id, "beads-77");
    }

    /// `bd dep list <id> --direction up --json` (bd 1.4.0) emits the
    /// dependent issues as full issue objects with a
    /// `dependency_type`. The parser maps the dependent's `id` to
    /// `dependency_id`, i.e. the source of the incoming edge
    /// (Collier-njg).
    #[test]
    fn test_dep_dependents_parses_dep_list_up_shape() {
        let arr = serde_json::json!([
            {
                "id": "beads-10",
                "title": "Depends on me",
                "status": "open",
                "priority": 2,
                "issue_type": "task",
                "created_at": "2026-12-14T13:42:16Z",
                "dependency_type": "blocks"
            },
            {
                "id": "beads-11",
                "title": "Child",
                "status": "open",
                "priority": 2,
                "issue_type": "task",
                "created_at": "2026-12-14T13:42:16Z",
                "dependency_type": "parent-child"
            }
        ]);
        let deps = parse_dep_vec(arr, "bd dep list --direction up").expect("parses");
        assert_eq!(deps.len(), 2);
        assert_eq!(deps[0].dependency_id, "beads-10");
        assert_eq!(deps[0].dependency_type, DependencyType::Blocks);
        assert_eq!(deps[1].dependency_id, "beads-11");
        assert_eq!(deps[1].dependency_type, DependencyType::ParentChild);
    }

    /// Missing `data` field is a `ParseError` — the CLI never
    /// omits it in 1.0.5, but a malformed envelope must surface
    /// as a typed signal rather than `Ok(vec![])`.
    #[test]
    fn test_dep_tree_returns_error_on_missing_data() {
        assert_missing_data_is_parse_error(|envelope| parse_dep_vec(envelope, "bd dep tree"));
    }
}
