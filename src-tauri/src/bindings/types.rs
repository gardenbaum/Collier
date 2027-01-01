//! Frontend-facing structs that cross the tauri-specta bridge.
//!
//! Kept separate from `beads::types` (which holds the domain types) so that
//! the IPC layer can evolve without touching the domain model. Today the
//! only inhabitant is `ListFilters`, used by `bd_list` to receive structured
//! filter arguments from the React IssueListView.

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::beads::{Issue, IssuePriority, IssueStatus, IssueType};

/// Serialize a unit-style enum (e.g. `IssueStatus`, `IssueType`) to its
/// bare snake_case CLI form. `unwrap_or_default` is unreachable in practice
/// (unit-enum serde never fails); the trim strips the wrapping JSON quotes.
/// `IssuePriority` is NOT routed through here — it is `#[repr(u8)]
/// Serialize_repr` and serializes as a bare integer via `(*p as u8).to_string()`.
fn unit_enum_arg<T: serde::Serialize>(value: &T) -> String {
    serde_json::to_string(value)
        .unwrap_or_default()
        .trim_matches('"')
        .to_string()
}

/// Push a `--flag value` pair iff `value` is `Some(non-empty string)`.
/// Matches the "no-op on empty string" contract shared by `description`,
/// `assignee`, and `external_ref` in both `CreateInput` and `UpdateInput`:
/// `--flag ""` would be accepted by `bd` but is noise, so we skip it and
/// force callers to think about presence.
fn push_flag_opt(args: &mut Vec<String>, flag: &str, value: Option<&String>) {
    if let Some(v) = value {
        if !v.is_empty() {
            args.push(flag.to_string());
            args.push(v.clone());
        }
    }
}

/// Push `flag value` whenever the field is `Some`, including
/// `Some("")`. Used by `UpdateInput`, where an empty string means
/// "clear this field" (`bd update --assignee ""` unassigns,
/// `--description ""` empties the description). Skipping the flag
/// would leave `bd update` with no flags at all, which bd answers
/// with the plain-text "No updates specified" (Collier-mnx).
fn push_flag_clearable(args: &mut Vec<String>, flag: &str, value: Option<&String>) {
    if let Some(v) = value {
        args.push(flag.to_string());
        args.push(v.clone());
    }
}

/// Push the `description` / `type` / `priority` triple that both
/// `CreateInput::to_args` and `UpdateInput::to_args` emit in the same
/// order. `description` skips on empty string (delegates to
/// `push_flag_opt`); `type` and `priority` skip on `None`. `UpdateInput`
/// has an extra `status` field that follows this triple — it stays
/// inline in the caller because `CreateInput` has no `status` field.
fn push_description_type_priority(
    args: &mut Vec<String>,
    description: Option<&String>,
    issue_type: Option<&IssueType>,
    priority: Option<&IssuePriority>,
) {
    push_flag_opt(args, "--description", description);

    if let Some(t) = issue_type {
        args.push("--type".to_string());
        args.push(unit_enum_arg(t));
    }

    if let Some(p) = priority {
        args.push("--priority".to_string());
        // ponytail: `IssuePriority` is `#[repr(u8)] Serialize_repr`,
        // so it serializes as a bare integer 0..4 — the form `bd` expects.
        args.push((*p as u8).to_string());
    }
}

/// Filter struct for `bd list --json`.
///
/// Every field is optional; an empty struct produces no filter arguments, and
/// the frontend can pass only the dimensions it actively filters by. Values
/// within one dimension combine as OR, dimensions combine as AND.
///
/// Only some dimensions can carry several values on the bd 1.4 CLI
/// (Collier-328): `--status` accepts repetition, but a repeated
/// `--priority` keeps only the last value, a repeated `--type` aborts
/// ("--type given more than once") and `--assignee` takes one value.
/// So `to_args` passes priority / type / assignee to bd only when a
/// single value is selected; with several values `bd_list` fetches
/// without that flag and narrows the result with [`ListFilters::matches`].
#[derive(Debug, Clone, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ListFilters {
    /// Filter by lifecycle status. Maps to `bd list --status` (repeatable).
    #[serde(default)]
    pub status: Option<Vec<IssueStatus>>,
    /// Filter by priority. One value maps to `bd list --priority`
    /// (bare integer 0..4); several are filtered after the fetch.
    #[serde(default)]
    pub priority: Option<Vec<IssuePriority>>,
    /// Filter by issue type. One value maps to `bd list --type`;
    /// several are filtered after the fetch.
    #[serde(default)]
    pub issue_type: Option<Vec<IssueType>>,
    /// Filter by label name. Maps to `bd list --label` (repeatable).
    #[serde(default)]
    pub labels: Option<Vec<String>>,
    /// Filter by assignee. One value maps to `bd list --assignee`;
    /// several are filtered after the fetch.
    #[serde(default)]
    pub assignees: Option<Vec<String>>,
    /// Free-text search. Maps to `bd list --search` (single).
    /// Empty string is treated as "not set" so the frontend can pass `""`
    /// without producing a no-op `--search ""` flag.
    #[serde(default)]
    pub search: Option<String>,
    /// Maximum number of issues to return. Maps to `bd list --limit` (single).
    #[serde(default)]
    pub limit: Option<u32>,
}

/// The one selected value of a filter dimension, or `None` when the
/// dimension is unset, empty or has several values.
fn single<T>(values: &Option<Vec<T>>) -> Option<&T> {
    match values.as_deref() {
        Some([one]) => Some(one),
        _ => None,
    }
}

/// True when the dimension has two or more values, i.e. it is not
/// sent to bd and has to be applied by [`ListFilters::matches`].
fn is_multi<T>(values: &Option<Vec<T>>) -> bool {
    values.as_ref().is_some_and(|v| v.len() > 1)
}

impl ListFilters {
    /// No filter and no limit: the list is the whole workspace, i.e.
    /// exactly what the watcher's snapshot holds.
    pub fn is_unfiltered(&self) -> bool {
        self.limit.is_none() && self.to_args().is_empty() && !self.needs_post_filter()
    }

    /// Convert the filter struct into the `bd list` CLI argv (no leading
    /// subcommand, no trailing `--json` — the caller is responsible for
    /// adding both).
    pub fn to_args(&self) -> Vec<String> {
        let mut args: Vec<String> = Vec::new();

        if let Some(statuses) = &self.status {
            for s in statuses {
                args.push("--status".to_string());
                args.push(unit_enum_arg(s));
            }
        }

        if let Some(p) = single(&self.priority) {
            args.push("--priority".to_string());
            // ponytail: `IssuePriority` is `#[repr(u8)] Serialize_repr`,
            // so it serializes as a bare integer 0..4 — the form `bd` expects.
            args.push((*p as u8).to_string());
        }

        if let Some(t) = single(&self.issue_type) {
            args.push("--type".to_string());
            args.push(unit_enum_arg(t));
        }

        if let Some(labels) = &self.labels {
            for l in labels {
                args.push("--label".to_string());
                args.push(l.clone());
            }
        }

        if let Some(a) = single(&self.assignees) {
            args.push("--assignee".to_string());
            args.push(a.clone());
        }

        if let Some(q) = &self.search {
            if !q.is_empty() {
                args.push("--search".to_string());
                args.push(q.clone());
            }
        }

        if let Some(n) = self.limit {
            args.push("--limit".to_string());
            args.push(n.to_string());
        }

        args
    }

    /// Whether `issue` passes the multi-value dimensions that
    /// [`ListFilters::to_args`] could not hand to bd (priority, type
    /// and assignee with two or more values; OR within a dimension).
    /// Single-value and unset dimensions always match here, since bd
    /// already applied them.
    pub fn matches(&self, issue: &Issue) -> bool {
        let priority_ok = !is_multi(&self.priority)
            || self
                .priority
                .as_ref()
                .is_some_and(|ps| ps.contains(&issue.priority));
        let type_ok = !is_multi(&self.issue_type)
            || self
                .issue_type
                .as_ref()
                .is_some_and(|ts| ts.contains(&issue.issue_type));
        let assignee_ok = !is_multi(&self.assignees)
            || self.assignees.as_ref().is_some_and(|as_| {
                issue
                    .assignee
                    .as_ref()
                    .is_some_and(|a| as_.iter().any(|x| x == a))
            });
        priority_ok && type_ok && assignee_ok
    }

    /// True when [`ListFilters::matches`] has anything to do.
    pub fn needs_post_filter(&self) -> bool {
        is_multi(&self.priority) || is_multi(&self.issue_type) || is_multi(&self.assignees)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::beads::{ISSUE_STATUS_IN_PROGRESS, ISSUE_STATUS_OPEN};

    #[test]
    fn test_to_args_with_empty_filters_returns_no_filter_args() {
        let filters = ListFilters::default();
        assert!(
            filters.to_args().is_empty(),
            "empty ListFilters must produce no CLI args"
        );
    }

    #[test]
    fn test_to_args_with_status_and_priority() {
        let filters = ListFilters {
            status: Some(vec![
                ISSUE_STATUS_OPEN.to_string(),
                ISSUE_STATUS_IN_PROGRESS.to_string(),
            ]),
            priority: Some(vec![IssuePriority::P0, IssuePriority::P2]),
            ..Default::default()
        };
        let args = filters.to_args();
        // Status repeats per value. Several priorities are not sent
        // to bd (a repeated --priority keeps only the last one);
        // `matches` applies them after the fetch (Collier-328).
        assert_eq!(args, vec!["--status", "open", "--status", "in_progress"]);
        assert!(filters.needs_post_filter());
    }

    #[test]
    fn test_to_args_with_search_and_limit() {
        let filters = ListFilters {
            search: Some("hello world".to_string()),
            limit: Some(10),
            ..Default::default()
        };
        let args = filters.to_args();
        assert_eq!(args, vec!["--search", "hello world", "--limit", "10"]);
    }

    #[test]
    fn test_to_args_with_labels_and_assignees_and_type() {
        let filters = ListFilters {
            issue_type: Some(vec![IssueType::Bug, IssueType::Feature]),
            labels: Some(vec!["urgent".to_string(), "frontend".to_string()]),
            assignees: Some(vec!["alice".to_string()]),
            ..Default::default()
        };
        let args = filters.to_args();
        // Two types would make bd abort ("--type given more than
        // once"), so they are left to `matches`; one assignee goes
        // to bd as is.
        assert_eq!(
            args,
            vec![
                "--label",
                "urgent",
                "--label",
                "frontend",
                "--assignee",
                "alice",
            ]
        );
    }

    fn issue(priority: IssuePriority, issue_type: IssueType, assignee: Option<&str>) -> Issue {
        Issue {
            priority,
            issue_type,
            assignee: assignee.map(str::to_string),
            ..Issue::empty()
        }
    }

    /// Several values within one dimension combine as OR; the
    /// dimensions combine as AND (Collier-328).
    #[test]
    fn test_matches_applies_multi_value_dimensions_as_or() {
        let filters = ListFilters {
            priority: Some(vec![IssuePriority::P1, IssuePriority::P3]),
            issue_type: Some(vec![IssueType::Bug, IssueType::Feature]),
            assignees: Some(vec!["alice".to_string(), "bob".to_string()]),
            ..Default::default()
        };
        assert!(filters.to_args().is_empty());
        assert!(filters.matches(&issue(IssuePriority::P1, IssueType::Bug, Some("alice"))));
        assert!(filters.matches(&issue(IssuePriority::P3, IssueType::Feature, Some("bob"))));
        assert!(!filters.matches(&issue(IssuePriority::P2, IssueType::Bug, Some("alice"))));
        assert!(!filters.matches(&issue(IssuePriority::P1, IssueType::Task, Some("alice"))));
        assert!(!filters.matches(&issue(IssuePriority::P1, IssueType::Bug, Some("carol"))));
        assert!(!filters.matches(&issue(IssuePriority::P1, IssueType::Bug, None)));
    }

    /// Single-value dimensions are bd's job; `matches` lets everything
    /// through for them and `needs_post_filter` stays false.
    #[test]
    fn test_single_values_go_to_bd_and_skip_post_filter() {
        let filters = ListFilters {
            priority: Some(vec![IssuePriority::P1]),
            issue_type: Some(vec![IssueType::Bug]),
            assignees: Some(vec!["alice".to_string()]),
            ..Default::default()
        };
        assert_eq!(
            filters.to_args(),
            vec!["--priority", "1", "--type", "bug", "--assignee", "alice"]
        );
        assert!(!filters.needs_post_filter());
        assert!(filters.matches(&issue(IssuePriority::P4, IssueType::Task, None)));
    }

    /// Empty vectors behave like an unset dimension.
    #[test]
    fn test_empty_dimensions_emit_nothing() {
        let filters = ListFilters {
            priority: Some(vec![]),
            issue_type: Some(vec![]),
            assignees: Some(vec![]),
            ..Default::default()
        };
        assert!(filters.to_args().is_empty());
        assert!(!filters.needs_post_filter());
    }

    #[test]
    fn test_to_args_with_empty_search_string_skips_flag() {
        let filters = ListFilters {
            search: Some(String::new()),
            ..Default::default()
        };
        assert!(
            filters.to_args().is_empty(),
            "empty search string must not produce a --search flag"
        );
    }

    #[test]
    fn test_to_args_combined_all_dimensions() {
        let filters = ListFilters {
            status: Some(vec![ISSUE_STATUS_OPEN.to_string()]),
            priority: Some(vec![IssuePriority::P1]),
            issue_type: Some(vec![IssueType::Task]),
            labels: Some(vec!["x".to_string()]),
            assignees: Some(vec!["bob".to_string()]),
            search: Some("query".to_string()),
            limit: Some(50),
        };
        let args = filters.to_args();
        assert_eq!(
            args,
            vec![
                "--status",
                "open",
                "--priority",
                "1",
                "--type",
                "task",
                "--label",
                "x",
                "--assignee",
                "bob",
                "--search",
                "query",
                "--limit",
                "50",
            ]
        );
    }
}

// ============================================================================
// CreateInput (task 21)
// ============================================================================

/// Input struct for `bd create --json`.
///
/// Every field except `title` is optional; an empty `CreateInput`
/// (with a title) produces a minimal-issue create. Empty strings on
/// optional `String` fields are treated as "not set" so the frontend
/// can pass `""` without producing a no-op `--description ""` flag.
/// Each `Option<Vec<_>>` is repeatable on the CLI (`--label x --label y`).
#[derive(Debug, Clone, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CreateInput {
    /// Required title. Maps to `bd create --title`.
    pub title: String,
    /// Optional description. Maps to `bd create --description`. Empty
    /// string is treated as "not set" to avoid emitting `--description ""`.
    #[serde(default)]
    pub description: Option<String>,
    /// Optional issue type. Maps to `bd create --type` (bare enum name,
    /// e.g. `"bug"`, `"feature"`). If `None`, the CLI defaults to `"task"`.
    #[serde(default)]
    pub issue_type: Option<IssueType>,
    /// Optional priority. Maps to `bd create --priority` as a bare
    /// integer 0..4 (`IssuePriority` is `#[repr(u8)] Serialize_repr`).
    /// If `None`, the CLI defaults to `2` (P2).
    #[serde(default)]
    pub priority: Option<IssuePriority>,
    /// Optional assignee / owner. Maps to `bd create --assignee`.
    /// Empty string is treated as "not set".
    #[serde(default)]
    pub assignee: Option<String>,
    /// Optional labels. Maps to `bd create --label` (repeatable, one
    /// `--label` flag per element).
    #[serde(default)]
    pub labels: Option<Vec<String>>,
    /// Optional external reference (e.g. GitHub issue id). Maps to
    /// `bd create --external-ref`. Empty string is treated as "not set".
    #[serde(default)]
    pub external_ref: Option<String>,
    /// Optional parent issue id (usually an epic). Maps to
    /// `bd create --parent`. Empty string is treated as "not set".
    #[serde(default)]
    pub parent: Option<String>,
}

impl CreateInput {
    /// Convert the input struct into the `bd create` CLI argv (no
    /// leading subcommand, no trailing `--json` — the caller is
    /// responsible for adding both).
    pub fn to_args(&self) -> Vec<String> {
        let mut args: Vec<String> = Vec::new();

        // `bd create` requires --title; the frontend validates this
        // before calling, but emit unconditionally so the contract is
        // total even if a future caller forgets the check.
        args.push("--title".to_string());
        args.push(self.title.clone());

        push_description_type_priority(
            &mut args,
            self.description.as_ref(),
            self.issue_type.as_ref(),
            self.priority.as_ref(),
        );

        push_flag_opt(&mut args, "--assignee", self.assignee.as_ref());

        if let Some(labels) = &self.labels {
            // Repeatable: one `--label` flag per element.
            for l in labels {
                args.push("--label".to_string());
                args.push(l.clone());
            }
        }

        push_flag_opt(&mut args, "--external-ref", self.external_ref.as_ref());

        push_flag_opt(&mut args, "--parent", self.parent.as_ref());

        args
    }
}

#[cfg(test)]
mod create_input_tests {
    use super::*;

    #[test]
    fn test_to_args_with_parent() {
        let input = CreateInput {
            title: "Child".to_string(),
            parent: Some("beads-epic".to_string()),
            ..Default::default()
        };
        assert_eq!(
            input.to_args(),
            vec!["--title", "Child", "--parent", "beads-epic"]
        );
        let empty = CreateInput {
            title: "Child".to_string(),
            parent: Some(String::new()),
            ..Default::default()
        };
        assert_eq!(empty.to_args(), vec!["--title", "Child"]);
    }

    /// Minimal case: only `title` set. Confirms no extra flags leak
    /// through when the frontend passes a default-constructed struct
    /// with just a title.
    #[test]
    fn test_to_args_with_minimal_title_only() {
        let input = CreateInput {
            title: "Ship T21".to_string(),
            ..Default::default()
        };
        let args = input.to_args();
        assert_eq!(args, vec!["--title", "Ship T21"]);
    }

    /// All fields populated. Confirms every flag is emitted in the
    /// expected order, with priority as a bare integer and labels
    /// repeated per element.
    #[test]
    fn test_to_args_with_all_fields() {
        let input = CreateInput {
            title: "Ship T21".to_string(),
            description: Some("Build the create form".to_string()),
            issue_type: Some(IssueType::Bug),
            priority: Some(IssuePriority::P1),
            assignee: Some("alice".to_string()),
            labels: Some(vec!["urgent".to_string(), "frontend".to_string()]),
            external_ref: Some("JIRA-42".to_string()),
            parent: None,
        };
        let args = input.to_args();
        assert_eq!(
            args,
            vec![
                "--title",
                "Ship T21",
                "--description",
                "Build the create form",
                "--type",
                "bug",
                "--priority",
                "1",
                "--assignee",
                "alice",
                "--label",
                "urgent",
                "--label",
                "frontend",
                "--external-ref",
                "JIRA-42",
            ]
        );
    }

    /// Empty `Option<String>` values for `description`, `assignee`, and
    /// `external_ref` must NOT emit a no-op flag. Also confirms `None`
    /// (the default) skips everything else.
    #[test]
    fn test_to_args_skips_empty_strings_and_none() {
        let input = CreateInput {
            title: "x".to_string(),
            description: Some(String::new()),
            issue_type: None,
            priority: None,
            assignee: Some(String::new()),
            labels: None,
            external_ref: Some(String::new()),
            parent: Some(String::new()),
        };
        let args = input.to_args();
        assert_eq!(args, vec!["--title", "x"]);
    }
}

// ============================================================================
// UpdateInput (task 22)
// ============================================================================

/// Input struct for `bd update <id> <flags> --json`.
///
/// Every field is `Option<T>`. The semantics: a `None` field is "don't
/// change" (the CLI is not invoked with that flag at all); a
/// `Some(value)` field is "set to this value". This matches the
/// dirty-detection contract on the React side: the panel only sends
/// fields the user actually edited.
///
/// **Label semantics (v1 simplification)**: the real `bd update` (1.0.5)
/// uses `--add-label` (repeatable) and `--remove-label` for label
/// edits — there is no "set the new full list" flag. The v1 frontend
/// does not expose label editing from this panel; the label field is
/// omitted from `UpdateInput` entirely. T34-T36 will add a dedicated
/// label-edit flow that computes the add/remove diff and calls the
/// right flags.
///
/// **Empty-string handling**: unlike `CreateInput`, `Some("")` for
/// `description` / `assignee` / `external_ref` means "clear this
/// field" and emits the flag with an empty value. `None` leaves the
/// field untouched.
#[derive(Debug, Clone, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInput {
    /// New title. Maps to `bd update --title`.
    #[serde(default)]
    pub title: Option<String>,
    /// New description. Maps to `bd update --description`. Empty
    /// string clears the description.
    #[serde(default)]
    pub description: Option<String>,
    /// New issue type. Maps to `bd update --type` (bare enum name,
    /// e.g. `"bug"`). `serde(rename_all = "snake_case")` produces the
    /// form the CLI expects.
    #[serde(default)]
    pub issue_type: Option<IssueType>,
    /// New priority. Maps to `bd update --priority` as a bare integer
    /// 0..4 (`IssuePriority` is `#[repr(u8)] Serialize_repr`).
    #[serde(default)]
    pub priority: Option<IssuePriority>,
    /// New lifecycle status. Maps to `bd update --status` (bare enum
    /// name, e.g. `"in_progress"`).
    #[serde(default)]
    pub status: Option<IssueStatus>,
    /// New assignee. Maps to `bd update --assignee` (the CLI uses
    /// `--assignee`, not `--owner`, even though the Rust `Issue` struct
    /// exposes the field as `owner` — the JSON keys differ, the
    /// flag-vs-attribute mismatch is intentional in the CLI). Empty
    /// string unassigns.
    #[serde(default)]
    pub assignee: Option<String>,
    /// New external reference. Maps to `bd update --external-ref`.
    /// Empty string clears it.
    #[serde(default)]
    pub external_ref: Option<String>,
    /// New acceptance criteria. Maps to `bd update --acceptance`.
    /// Empty string clears them.
    #[serde(default)]
    pub acceptance_criteria: Option<String>,
    /// New design notes. Maps to `bd update --design`. Empty string
    /// clears them.
    #[serde(default)]
    pub design: Option<String>,
    /// New notes. bd refuses `--notes ""` and refuses to replace
    /// non-empty notes without `--force`, so an empty string maps to
    /// `--clear-notes` and any other value to `--notes <v> --force`
    /// (the editor always sends the full replacement text).
    #[serde(default)]
    pub notes: Option<String>,
    /// `true` runs `bd update --claim`: assignee = current actor,
    /// status = in_progress, atomically. `false` / `None` = no-op.
    #[serde(default)]
    pub claim: Option<bool>,
    /// Due date. Maps to `bd update --due` (`YYYY-MM-DD`, an RFC 3339
    /// time, or bd's relative forms such as `+1d`). Empty string
    /// clears it.
    #[serde(default)]
    pub due: Option<String>,
    /// Defer-until date. Maps to `bd update --defer`; bd then sets the
    /// status to `deferred` and wakes the issue to `open` at that time.
    /// Empty string clears it (and bd reopens the issue).
    #[serde(default)]
    pub defer: Option<String>,
    /// `true` passes `--force`, so a new assignee replaces another
    /// actor's live in-progress claim (bd 1.5 refuses it otherwise,
    /// see `BdError::ClaimHeld`). Only after the person confirmed.
    #[serde(default)]
    pub take_over: Option<bool>,
}

impl UpdateInput {
    /// Convert the input struct into the `bd update` CLI argv (no
    /// leading subcommand, no positional `<id>`, no trailing `--json`
    /// — the caller is responsible for adding all three).
    pub fn to_args(&self) -> Vec<String> {
        let mut args: Vec<String> = Vec::new();

        if let Some(t) = &self.title {
            args.push("--title".to_string());
            args.push(t.clone());
        }

        // Description is clearable on update, so it goes through
        // `push_flag_clearable` instead of the shared triple helper
        // (which skips empty strings, the right call for create).
        push_flag_clearable(&mut args, "--description", self.description.as_ref());
        push_description_type_priority(
            &mut args,
            None,
            self.issue_type.as_ref(),
            self.priority.as_ref(),
        );

        if let Some(s) = &self.status {
            args.push("--status".to_string());
            args.push(unit_enum_arg(s));
        }

        push_flag_clearable(&mut args, "--assignee", self.assignee.as_ref());

        push_flag_clearable(&mut args, "--external-ref", self.external_ref.as_ref());

        push_flag_clearable(&mut args, "--acceptance", self.acceptance_criteria.as_ref());
        push_flag_clearable(&mut args, "--design", self.design.as_ref());

        match self.notes.as_deref() {
            Some("") => args.push("--clear-notes".to_string()),
            Some(n) => {
                args.push("--notes".to_string());
                args.push(n.to_string());
                args.push("--force".to_string());
            }
            None => {}
        }

        if self.claim == Some(true) {
            args.push("--claim".to_string());
        }

        push_flag_clearable(&mut args, "--due", self.due.as_ref());
        push_flag_clearable(&mut args, "--defer", self.defer.as_ref());

        if self.take_over == Some(true) && !args.iter().any(|a| a == "--force") {
            args.push("--force".to_string());
        }

        args
    }
}

#[cfg(test)]
mod update_input_tests {
    use super::*;
    use crate::beads::{ISSUE_STATUS_BLOCKED, ISSUE_STATUS_IN_PROGRESS};

    /// `UpdateInput::default()` produces no CLI args at all. The caller
    /// still appends the positional `<id>` and `--json` — but the
    /// input itself must not contribute anything when nothing was
    /// changed. Catches a regression where a future field defaults to
    /// "send this flag even on None".
    #[test]
    fn test_to_args_with_no_changes_returns_no_args() {
        let input = UpdateInput::default();
        assert!(
            input.to_args().is_empty(),
            "default UpdateInput must produce no CLI args"
        );
    }

    /// `take_over` adds `--force` once, also next to replaced notes.
    #[test]
    fn test_to_args_take_over_forces_once() {
        let input = UpdateInput {
            assignee: Some("ada".to_string()),
            take_over: Some(true),
            ..Default::default()
        };
        assert_eq!(input.to_args(), vec!["--assignee", "ada", "--force"]);
        let with_notes = UpdateInput {
            notes: Some("N".to_string()),
            take_over: Some(true),
            ..Default::default()
        };
        assert_eq!(with_notes.to_args(), vec!["--notes", "N", "--force"]);
    }

    /// A single-field edit (title only) emits exactly that one flag.
    /// This is the dirty-detection contract: the panel only sends
    /// what the user actually edited, so an "only title changed" save
    /// produces a minimal `bd update` call.
    #[test]
    fn test_to_args_text_fields_and_clearing() {
        let input = UpdateInput {
            acceptance_criteria: Some("AC".to_string()),
            design: Some(String::new()),
            notes: Some("N".to_string()),
            ..Default::default()
        };
        assert_eq!(
            input.to_args(),
            vec![
                "--acceptance",
                "AC",
                "--design",
                "",
                "--notes",
                "N",
                "--force"
            ]
        );
        let clear = UpdateInput {
            notes: Some(String::new()),
            ..Default::default()
        };
        assert_eq!(clear.to_args(), vec!["--clear-notes"]);
    }

    #[test]
    fn update_due_and_defer_set_and_clear() {
        let set = UpdateInput {
            due: Some("2026-12-31".to_string()),
            defer: Some("+2d".to_string()),
            ..Default::default()
        };
        assert_eq!(set.to_args(), vec!["--due", "2026-12-31", "--defer", "+2d"]);
        let clear = UpdateInput {
            due: Some(String::new()),
            defer: Some(String::new()),
            ..Default::default()
        };
        assert_eq!(clear.to_args(), vec!["--due", "", "--defer", ""]);
    }

    #[test]
    fn test_to_args_claim() {
        let claim = UpdateInput {
            claim: Some(true),
            ..Default::default()
        };
        assert_eq!(claim.to_args(), vec!["--claim"]);
        let no = UpdateInput {
            claim: Some(false),
            ..Default::default()
        };
        assert!(no.to_args().is_empty());
    }

    #[test]
    fn test_to_args_with_title_only() {
        let input = UpdateInput {
            title: Some("Renamed".to_string()),
            ..Default::default()
        };
        let args = input.to_args();
        assert_eq!(args, vec!["--title", "Renamed"]);
    }

    /// Multi-field edit: priority emits a bare integer, status and
    /// type emit their snake_case names. Confirms the three enum
    /// fields use the same serialization dance as `CreateInput`.
    #[test]
    fn test_to_args_with_priority_and_status() {
        let input = UpdateInput {
            priority: Some(IssuePriority::P1),
            status: Some(ISSUE_STATUS_IN_PROGRESS.to_string()),
            ..Default::default()
        };
        let args = input.to_args();
        assert_eq!(args, vec!["--priority", "1", "--status", "in_progress"]);
    }

    /// `Some("")` on the three text fields means "clear": each emits
    /// its flag with an empty value, so unassigning or emptying the
    /// description reaches bd instead of producing a flag-less
    /// `bd update` ("No updates specified", Collier-mnx).
    #[test]
    fn test_to_args_emits_empty_string_text_fields_as_clear() {
        let input = UpdateInput {
            description: Some(String::new()),
            assignee: Some(String::new()),
            external_ref: Some(String::new()),
            ..Default::default()
        };
        assert_eq!(
            input.to_args(),
            vec!["--description", "", "--assignee", "", "--external-ref", ""]
        );
    }

    /// All fields populated. Confirms the full flag set and the
    /// expected ordering (matches the field declaration order in
    /// `UpdateInput`).
    #[test]
    fn test_to_args_with_all_fields() {
        let input = UpdateInput {
            title: Some("New title".to_string()),
            description: Some("New body".to_string()),
            issue_type: Some(IssueType::Feature),
            priority: Some(IssuePriority::P2),
            status: Some(ISSUE_STATUS_BLOCKED.to_string()),
            assignee: Some("bob".to_string()),
            external_ref: Some("JIRA-7".to_string()),
            ..Default::default()
        };
        let args = input.to_args();
        assert_eq!(
            args,
            vec![
                "--title",
                "New title",
                "--description",
                "New body",
                "--type",
                "feature",
                "--priority",
                "2",
                "--status",
                "blocked",
                "--assignee",
                "bob",
                "--external-ref",
                "JIRA-7",
            ]
        );
    }

    /// E06: the same fixture as `src/lib/filter-parity.test.ts`. bd
    /// applies status and labels and single values; Rust only
    /// post-filters multi-value priority, type and assignee. A single
    /// value is doubled here so the post-filter handles it too, which
    /// checks the shared semantics (OR within a dimension,
    /// case-sensitive assignees, unassigned never matches).
    #[test]
    fn filter_parity_fixture_matches_the_frontend_cases() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../../src/test/fixtures/filter-parity.json"
        ))
        .expect("fixture is JSON");
        let issues: Vec<Issue> =
            serde_json::from_value(fixture["issues"].clone()).expect("fixture issues parse");

        fn doubled<T: serde::de::DeserializeOwned + Clone>(
            v: &serde_json::Value,
        ) -> Option<Vec<T>> {
            let mut values: Vec<T> = serde_json::from_value(v.clone()).ok()?;
            if values.len() == 1 {
                values.push(values[0].clone());
            }
            Some(values)
        }

        let mut checked = 0;
        for case in fixture["cases"].as_array().expect("cases") {
            let select = case["select"].as_object().expect("select");
            if select
                .keys()
                .any(|k| !matches!(k.as_str(), "priority" | "type" | "assignees"))
            {
                continue; // status and labels are bd's job
            }
            let filters = ListFilters {
                priority: select.get("priority").and_then(doubled),
                issue_type: select.get("type").and_then(doubled),
                assignees: select.get("assignees").and_then(doubled),
                ..ListFilters::default()
            };
            let got: Vec<&str> = issues
                .iter()
                .filter(|i| filters.matches(i))
                .map(|i| i.id.as_str())
                .collect();
            let expect: Vec<&str> = case["expect"]
                .as_array()
                .expect("expect")
                .iter()
                .map(|v| v.as_str().expect("id"))
                .collect();
            assert_eq!(got, expect, "case {}", case["name"]);
            checked += 1;
        }
        assert!(checked >= 7, "covered {checked} cases");
    }
}
