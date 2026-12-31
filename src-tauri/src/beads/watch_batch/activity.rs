//! The activity of one batch (B03): the field changes between the old
//! and the new version of an issue, compact for the UI to translate.

use std::collections::HashSet;

use serde::Serialize;
use specta::Type;

use crate::beads::{Issue, IssuePriority};

/// A field the activity feed shows as before → after.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ScalarField {
    Status,
    Priority,
    Assignee,
    Title,
    IssueType,
    Parent,
}

/// A long text field, reported only as "changed".
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum DetailField {
    Description,
    Notes,
    Design,
    AcceptanceCriteria,
}

/// One visible difference between two versions of an issue; the same
/// shape `src/lib/activity.ts` groups and renders.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(untagged)]
pub enum ActivityChange {
    Scalar {
        field: ScalarField,
        from: Option<String>,
        to: Option<String>,
    },
    Labels {
        field: LabelsTag,
        added: Vec<String>,
        removed: Vec<String>,
    },
    Details {
        field: DetailsTag,
        names: Vec<DetailField>,
    },
}

/// The `field: "labels"` tag of [`ActivityChange::Labels`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum LabelsTag {
    Labels,
}

/// The `field: "details"` tag of [`ActivityChange::Details`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum DetailsTag {
    Details,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ActivityKind {
    Created,
    Updated,
    Deleted,
}

/// One activity entry of a batch. `title` of a deletion is the title
/// the issue had before it vanished. There is no actor: bd's list
/// output doesn't say who changed an issue.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ActivityRecord {
    pub issue_id: String,
    pub title: String,
    pub kind: ActivityKind,
    pub changes: Vec<ActivityChange>,
}

fn priority_label(priority: IssuePriority) -> String {
    format!("P{}", priority as u8)
}

fn non_empty(value: Option<&str>) -> Option<String> {
    value.filter(|v| !v.is_empty()).map(str::to_owned)
}

fn issue_type_name(issue: &Issue) -> Option<String> {
    serde_json::to_value(issue.issue_type)
        .ok()
        .and_then(|v| v.as_str().map(str::to_owned))
}

fn scalar(issue: &Issue, field: ScalarField) -> Option<String> {
    match field {
        ScalarField::Status => non_empty(Some(&issue.status)),
        ScalarField::Priority => Some(priority_label(issue.priority)),
        ScalarField::Assignee => non_empty(issue.assignee.as_deref()),
        ScalarField::Title => non_empty(Some(&issue.title)),
        ScalarField::IssueType => issue_type_name(issue),
        ScalarField::Parent => non_empty(issue.parent.as_deref()),
    }
}

fn detail(issue: &Issue, field: DetailField) -> &str {
    let value = match field {
        DetailField::Description => &issue.description,
        DetailField::Notes => &issue.notes,
        DetailField::Design => &issue.design,
        DetailField::AcceptanceCriteria => &issue.acceptance_criteria,
    };
    value.as_deref().unwrap_or("")
}

const SCALAR_FIELDS: [ScalarField; 6] = [
    ScalarField::Status,
    ScalarField::Priority,
    ScalarField::Assignee,
    ScalarField::Title,
    ScalarField::IssueType,
    ScalarField::Parent,
];

const DETAIL_FIELDS: [DetailField; 4] = [
    DetailField::Description,
    DetailField::Notes,
    DetailField::Design,
    DetailField::AcceptanceCriteria,
];

/// The visible differences between two versions of an issue, in the
/// order the feed shows them. Long texts appear only by name.
pub fn diff_issue(prev: &Issue, next: &Issue) -> Vec<ActivityChange> {
    let mut changes = Vec::new();
    for field in SCALAR_FIELDS {
        let from = scalar(prev, field);
        let to = scalar(next, field);
        if from != to {
            changes.push(ActivityChange::Scalar { field, from, to });
        }
    }
    let before: HashSet<&str> = prev.labels.iter().map(|l| l.name.as_str()).collect();
    let after: HashSet<&str> = next.labels.iter().map(|l| l.name.as_str()).collect();
    let mut added: Vec<String> = after.difference(&before).map(|s| (*s).to_owned()).collect();
    let mut removed: Vec<String> = before.difference(&after).map(|s| (*s).to_owned()).collect();
    added.sort();
    removed.sort();
    if !added.is_empty() || !removed.is_empty() {
        changes.push(ActivityChange::Labels {
            field: LabelsTag::Labels,
            added,
            removed,
        });
    }
    let names: Vec<DetailField> = DETAIL_FIELDS
        .into_iter()
        .filter(|f| detail(prev, *f) != detail(next, *f))
        .collect();
    if !names.is_empty() {
        changes.push(ActivityChange::Details {
            field: DetailsTag::Details,
            names,
        });
    }
    changes
}
