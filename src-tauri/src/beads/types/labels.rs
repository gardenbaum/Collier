//! Labels, comments and the label/assignee aggregates.

use chrono::{DateTime, Utc};
use serde::de::{self, Deserializer, Visitor};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::fmt;

// ============================================================================
// Label & Comment
// ============================================================================

/// A label attached to an issue. Beads v1 has no colour metadata
/// for labels, but the v1 `bd list --json` output may emit labels
/// as either a bare string (`"security"`) or a `{name, color}`
/// object depending on the CLI build. Both shapes are accepted by
/// the custom `Deserialize` impl below; serialization is unchanged
/// (the `Label { name, color }` shape). The frontend bindings
/// (specta-generated `bindings.ts`) keep the `Label` name.
#[derive(Debug, Clone, PartialEq, Serialize, Type)]
pub struct Label {
    pub name: String,
    pub color: Option<String>,
}

impl<'de> Deserialize<'de> for Label {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        struct LabelVisitor;

        impl<'de> Visitor<'de> for LabelVisitor {
            type Value = Label;

            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("a label string or a {name, color} object")
            }

            fn visit_str<E>(self, s: &str) -> Result<Self::Value, E>
            where
                E: de::Error,
            {
                Ok(Label {
                    name: s.to_string(),
                    color: None,
                })
            }

            fn visit_string<E>(self, s: String) -> Result<Self::Value, E>
            where
                E: de::Error,
            {
                Ok(Label {
                    name: s,
                    color: None,
                })
            }

            fn visit_map<M>(self, mut map: M) -> Result<Self::Value, M::Error>
            where
                M: de::MapAccess<'de>,
            {
                #[derive(Deserialize)]
                struct Raw {
                    #[serde(default)]
                    name: String,
                    #[serde(default)]
                    color: Option<String>,
                }
                let raw: Raw =
                    Deserialize::deserialize(de::value::MapAccessDeserializer::new(&mut map))?;
                Ok(Label {
                    name: raw.name,
                    color: raw.color,
                })
            }
        }

        deserializer.deserialize_any(LabelVisitor)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct Comment {
    pub id: String,
    pub author: String,
    pub body: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: Option<DateTime<Utc>>,
}

/// One row of `bd label list-all --json`.
///
/// The real CLI (1.0.5, 2026-06-17) emits a list of
/// `[{ label: "<name>", count: <u32> }, ...]` — no `data`
/// envelope wrapper, just a bare array. `count` is the number of
/// issues carrying the label, which is the v1 source of truth for
/// the "usage count" the frontend renders next to each label.
///
/// ponytail: I chose to model `count` as `u32` (the CLI's native
/// type) rather than a `Label` wrapper struct, because (a) the
/// CLI doesn't carry label colours (Beads labels are plain text —
/// see AGENTS.md / AC-12), so reusing the existing `Label { name,
/// color: Option<String> }` struct would force a `color: None`
/// everywhere, and (b) the `count` is a sibling of `label`, not a
/// derived field. A flat `LabelWithCount { label, count }` is the
/// honest shape; any future "label has metadata" expansion
/// becomes a new struct, not a v1 break.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LabelWithCount {
    pub label: String,
    pub count: u32,
}

/// One row of `bd_assignee_list_all` — distinct assignee
/// across the whole `.beads/` database, with the count of issues
/// assigned to them.
///
/// Mirror of `LabelWithCount`: the Beads CLI (v1.0.5) does not
/// expose an `assignee list-all` subcommand, so we derive the
/// distinct `(assignee, count)` pairs from a full `bd list --json`
/// pass on the Rust side. Sorted by name so the frontend renders
/// in a stable order without re-sorting.
///
/// `count` is the number of issues currently assigned to that user.
/// Unassigned issues (`assignee = None`) are NOT included — the
/// frontend renders an explicit "Unassigned" affordance only when
/// the user actively opts in (separate from this list).
///
/// ponytail: the struct shape is intentionally identical to
/// `LabelWithCount { label, count }` rather than a richer
/// `Assignee { name, email, ... }`. Beads' owner model in v1 is
/// just a string with no metadata; a richer struct would force
/// `Option::None`s everywhere today and constrain a v2 metadata
/// shape prematurely. Reuse the flat shape; expand when a real
/// metadata field lands.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AssigneeWithCount {
    pub assignee: String,
    pub count: u32,
}

/// Result of `bd label propagate <parent> <label> --json`.
///
/// The real CLI (1.0.5, 2026-06-17) returns a flat array of
/// per-child entries `[{ issue_id, label, status }, ...]`, where
/// `status` is `"added"` or `"skipped"` (children that already
/// carry the label are reported as `skipped`). The Rust command
/// flattens that array into a `PropagationReport { added, skipped,
/// errors }` summary — the frontend doesn't need the per-child
/// rows, just the totals for the toast message.
///
/// `errors` collects any non-`added`/`skipped` statuses (or
/// unexpected shapes) as their stringified representation. The
/// `added` + `skipped` counts cover the happy path; a non-empty
/// `errors` vec tells the frontend the propagate was partial.
///
/// ponytail: `Default` is kept on the struct (so the mapper can
/// `PropagationReport::default()` for the empty-array CLI case) but
/// the fields are NOT decorated with `#[serde(default)]`. All three
/// are always populated by the Rust mapper before crossing the
/// bridge, so the TS type keeps them as required fields
/// (`{ added, skipped, errors }`, not `{ added?, skipped?, errors? }`)
/// — the v1 contract is "always present".
#[derive(Debug, Clone, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PropagationReport {
    pub added: u32,
    pub skipped: u32,
    pub errors: Vec<String>,
}

impl PropagationReport {
    /// ponytail: dedupe of the 3-row `for row in rows { match status {…} }`
    /// accumulator that previously lived inline in `bd_label_propagate`
    /// (production) plus the two propagation happy-path tests. The CLI
    /// shape is a flat array of `{ issue_id, label, status }` rows
    /// where `status` is one of `"added"`, `"skipped"`, or anything else
    /// (unknown future statuses land in `errors` rather than being
    /// silently dropped so the frontend can surface a partial
    /// propagation). Takes any `IntoIterator<Item = serde_json::Value>`
    /// so callers can pass a `Vec<Value>`, an `impl Iterator`, or the
    /// `parse_label_propagate_rows` output directly without a
    /// `.collect()` round-trip.
    pub fn from_rows<I>(rows: I) -> Self
    where
        I: IntoIterator<Item = serde_json::Value>,
    {
        let mut report = Self::default();
        for row in rows {
            let status = row.get("status").and_then(|v| v.as_str()).unwrap_or("");
            match status {
                "added" => report.added = report.added.saturating_add(1),
                "skipped" => report.skipped = report.skipped.saturating_add(1),
                other => report.errors.push(other.to_string()),
            }
        }
        report
    }
}
