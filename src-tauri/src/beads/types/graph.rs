//! The dependency graph the graph view renders.

use serde::{Deserialize, Serialize};
use specta::Type;

use super::*;

// ============================================================================
// Dependency Graph (M3 R7)
// ============================================================================
//
// One node per issue + one edge per `Dependency` row from
// `bd list --json`. Sourced from a single `bd list --all --json`
// call so the React `DepGraphView` never has to fan out N `bd show`
// requests just to render the canvas. The shape is intentionally
// minimal — anything the frontend doesn't need (description, owner,
// labels, timestamps) is dropped here so the bridge payload stays
// small even on 500-issue workspaces.
//
// Edge direction follows the bd `Dependency` semantics: each edge
// points FROM the dependent issue TO its dependency (the issue
// being depended on / the upstream blocker). E.g. for
// `MIGRATE blocks OPT`, the edge is `(OPT, MIGRATE, blocks)` —
// OPT depends on MIGRATE. The frontend reverses this for arrow
// rendering if it wants "MIGRATE -> OPT" semantics ("X blocks Y").
//
// Status is included so the frontend can highlight `blocked`
// nodes without a second `bd blocked` round-trip.

/// One node in the dependency graph. Carries just enough for the
/// frontend to render a labelled card and colour it by status /
/// type without another round-trip.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GraphNode {
    pub id: String,
    pub title: String,
    pub status: IssueStatus,
    pub priority: IssuePriority,
    pub issue_type: IssueType,
}

/// One directed edge in the dependency graph. `source` is the
/// dependent issue (the one that "needs" `target`); `target` is
/// the issue being depended on. `dep_type` is the raw bd edge
/// kind so the frontend can colour / dash it per type.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GraphEdge {
    pub source: String,
    pub target: String,
    pub dep_type: DependencyType,
}

/// The full graph payload. `nodes` are de-duplicated by id;
/// `edges` is the multiset of dependency rows from `bd list`
/// (with the source side filled in from the enclosing `Issue`).
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Graph {
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
    /// Ids of the longest chain of open blockers, first blocker
    /// first (see `graph::critical_path`).
    #[serde(default)]
    pub critical_path: Vec<String>,
}
