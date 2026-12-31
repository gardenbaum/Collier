//! Ready and blocked computed from the watcher's snapshot (Tempo-02
//! package 2, Collier-lj0.3), so switching to these views starts no bd
//! process.
//!
//! bd keeps an `is_blocked` flag per issue and does not print it in
//! `bd list --json`, so this module derives it from the dependency
//! rows the list does print, the way bd 1.4.2 recomputes it
//! (`internal/storage/issueops/blocked_consistency.go`):
//!
//! - an issue is blocked when it is neither closed nor pinned and has
//!   a `blocks` or `conditional-blocks` dependency on an issue that is
//!   neither closed nor pinned;
//! - or when its parent (`parent-child`) is blocked *exogenously*: the
//!   parent has a blocking reason outside its own subtree (bd walks
//!   four parent levels up from the reason's target), or it has none
//!   of its own and inherits from its parent. A parent that blocks only
//!   on its own children ("close gate" epics) does not darken them.
//!
//! `bd ready` (default flags) is then every open issue
//! that is not blocked, not deferred to a future time, not a child of
//! such a deferred parent, and not of an infrastructure type, in
//! priority, then creation, then id order.
//!
//! What the snapshot cannot show is left to bd: [`unsupported`] names
//! the cases (a `waits-for` gate, a custom status, a custom type) and
//! the caller asks bd instead. Everything else is checked against bd
//! once per workspace and app session (see `ready_blocked`); a
//! mismatch switches the workspace back to bd and is counted in the
//! diagnostics window.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use chrono::{DateTime, Utc};

use crate::beads::{DependencyType, Issue, IssueRow, IssueType, ISSUE_STATUS_CLOSED};

/// bd's `pinned` status: like closed, never blocked and never blocking.
const STATUS_PINNED: &str = "pinned";

/// The statuses bd 1.4.2 knows. Any other one is a custom status,
/// whose category (and so whether `bd ready` lists it) the list does
/// not print.
const BUILT_IN_STATUSES: [&str; 7] = [
    "open",
    "in_progress",
    "blocked",
    "deferred",
    "closed",
    "pinned",
    "hooked",
];

/// How far bd walks up from a reason's target to decide whether it
/// lies in the parent's own subtree (`subtreeWalkDepth`).
const SUBTREE_WALK_DEPTH: usize = 4;

/// Why the snapshot alone cannot decide; the caller asks bd.
pub fn unsupported(issues: &[Arc<Issue>]) -> Option<&'static str> {
    let ids: HashSet<&str> = issues.iter().map(|issue| issue.id.as_str()).collect();
    for issue in issues {
        if issue.status == ISSUE_STATUS_CLOSED {
            continue;
        }
        if !BUILT_IN_STATUSES.contains(&issue.status.as_str()) {
            return Some("custom status");
        }
        if issue.issue_type == IssueType::Other {
            return Some("custom type");
        }
        if issue
            .dependencies
            .iter()
            .any(|dep| dep.dependency_type == DependencyType::WaitsFor)
        {
            return Some("waits-for gate");
        }
        // A blocker the list does not hold (bd's full list hides gates
        // and other infrastructure issues) may be open: only bd knows.
        if issue.dependencies.iter().any(|dep| {
            matches!(
                dep.dependency_type,
                DependencyType::Blocks | DependencyType::ConditionalBlocks
            ) && !ids.contains(dep.dependency_id.as_str())
        }) {
            return Some("blocker outside the list");
        }
    }
    None
}

fn settled(status: &str) -> bool {
    status == ISSUE_STATUS_CLOSED || status == STATUS_PINNED
}

/// The dependency graph of one snapshot, by id.
struct Graph<'a> {
    by_id: HashMap<&'a str, &'a Issue>,
    /// Each issue's `parent-child` parents (usually one).
    parents: HashMap<&'a str, Vec<&'a str>>,
}

impl<'a> Graph<'a> {
    fn new(issues: &'a [Arc<Issue>]) -> Self {
        let mut by_id = HashMap::with_capacity(issues.len());
        let mut parents: HashMap<&str, Vec<&str>> = HashMap::new();
        for issue in issues {
            by_id.insert(issue.id.as_str(), &**issue);
            for dep in &issue.dependencies {
                if dep.dependency_type == DependencyType::ParentChild {
                    parents
                        .entry(issue.id.as_str())
                        .or_default()
                        .push(dep.dependency_id.as_str());
                }
            }
        }
        Self { by_id, parents }
    }

    fn parents_of(&self, id: &str) -> &[&'a str] {
        self.parents.get(id).map_or(&[], Vec::as_slice)
    }

    /// The open blockers of `issue`: targets of its `blocks` and
    /// `conditional-blocks` rows that exist and are not settled.
    fn reasons(&self, issue: &'a Issue) -> Vec<&'a str> {
        issue
            .dependencies
            .iter()
            .filter(|dep| {
                matches!(
                    dep.dependency_type,
                    DependencyType::Blocks | DependencyType::ConditionalBlocks
                )
            })
            .filter_map(|dep| self.by_id.get(dep.dependency_id.as_str()))
            .filter(|target| !settled(&target.status))
            .map(|target| target.id.as_str())
            .collect()
    }

    /// Whether every parent chain from `target` reaches `ancestor`
    /// within [`SUBTREE_WALK_DEPTH`] levels, as bd's LEFT JOIN walk
    /// decides it (each chain is one row; one row that misses makes
    /// the reason exogenous).
    fn inside_subtree(&self, target: &str, ancestor: &str, depth: usize) -> bool {
        let parents = self.parents_of(target);
        if parents.is_empty() {
            return false;
        }
        parents.iter().all(|&parent| {
            parent == ancestor
                || (depth < SUBTREE_WALK_DEPTH && self.inside_subtree(parent, ancestor, depth + 1))
        })
    }
}

/// The ids bd marks `is_blocked`.
pub fn blocked_ids(issues: &[Arc<Issue>]) -> HashSet<String> {
    let graph = Graph::new(issues);
    let live: Vec<&Issue> = issues
        .iter()
        .map(|issue| &**issue)
        .filter(|issue| !settled(&issue.status))
        .collect();
    let reasons: HashMap<&str, Vec<&str>> = live
        .iter()
        .map(|issue| (issue.id.as_str(), graph.reasons(issue)))
        .collect();
    // Blocked parents whose reasons all lie in their own subtree. Those
    // without a reason of their own are added as they turn blocked (they
    // stay explained only while nothing unexplained lies above them).
    let inner: HashSet<&str> = reasons
        .iter()
        .filter(|(id, targets)| {
            !targets.is_empty()
                && targets
                    .iter()
                    .all(|target| graph.inside_subtree(target, id, 1))
        })
        .map(|(id, _)| *id)
        .collect();

    let mut blocked: HashSet<&str> = reasons
        .iter()
        .filter(|(_, targets)| !targets.is_empty())
        .map(|(id, _)| *id)
        .collect();
    // bd's fixpoint: a child inherits from a parent that is blocked and
    // not explained by its own subtree, one level per pass.
    loop {
        let explained = explained_set(&graph, &blocked, &inner, &reasons);
        let mut grew = false;
        for issue in &live {
            let id = issue.id.as_str();
            if blocked.contains(id) {
                continue;
            }
            let inherits = graph.parents_of(id).iter().any(|parent| {
                blocked.contains(parent)
                    && !explained.contains(parent)
                    && graph.by_id.get(parent).is_some_and(|p| !settled(&p.status))
            });
            if inherits {
                blocked.insert(id);
                grew = true;
            }
        }
        if !grew {
            break;
        }
    }
    blocked.into_iter().map(str::to_owned).collect()
}

/// The greatest set of blocked parents that may not darken their
/// children (bd's `pruneExplainedByAncestryInTx`): start from those
/// explained by their own subtree and those without a reason, and drop
/// any member with a blocked parent outside the set until none drops.
fn explained_set<'a>(
    graph: &Graph<'a>,
    blocked: &HashSet<&'a str>,
    inner: &HashSet<&'a str>,
    reasons: &HashMap<&'a str, Vec<&'a str>>,
) -> HashSet<&'a str> {
    let mut set: HashSet<&str> = blocked
        .iter()
        .copied()
        .filter(|id| inner.contains(id) || reasons.get(id).is_none_or(Vec::is_empty))
        .collect();
    loop {
        let drop: Vec<&str> = set
            .iter()
            .copied()
            .filter(|id| {
                graph.parents_of(id).iter().any(|parent| {
                    blocked.contains(parent)
                        && !set.contains(parent)
                        && graph.by_id.get(parent).is_some_and(|p| !settled(&p.status))
                })
            })
            .collect();
        if drop.is_empty() {
            return set;
        }
        for id in drop {
            set.remove(id);
        }
    }
}

/// Issue types `bd ready` never lists (`ReadyWorkExcludeTypes`; the
/// others it names, such as `rig` or `agent`, parse as
/// [`IssueType::Other`], which [`unsupported`] hands to bd).
fn excluded_type(issue_type: IssueType) -> bool {
    matches!(
        issue_type,
        IssueType::Gate | IssueType::Molecule | IssueType::Message
    )
}

/// What `bd ready --limit 0` lists, from the snapshot.
pub fn ready_rows(issues: &[Arc<Issue>], now: DateTime<Utc>) -> Vec<IssueRow> {
    let blocked = blocked_ids(issues);
    let deferred = |issue: &Issue| issue.defer_until.is_some_and(|at| at > now);
    let deferred_parents: HashSet<&str> = issues
        .iter()
        .filter(|issue| deferred(issue))
        .map(|issue| issue.id.as_str())
        .collect();
    let mut ready: Vec<&Issue> = issues
        .iter()
        .map(|issue| &**issue)
        // `bd ready` pins the status to `open` (plus custom statuses of
        // the active category, which `unsupported` hands to bd): an
        // issue in progress is taken, not ready.
        .filter(|issue| issue.status == "open")
        .filter(|issue| !blocked.contains(&issue.id))
        .filter(|issue| !deferred(issue))
        .filter(|issue| {
            !issue.dependencies.iter().any(|dep| {
                dep.dependency_type == DependencyType::ParentChild
                    && deferred_parents.contains(dep.dependency_id.as_str())
            })
        })
        .filter(|issue| !excluded_type(issue.issue_type))
        .collect();
    ready.sort_by(|a, b| {
        (a.priority as u8)
            .cmp(&(b.priority as u8))
            .then(a.created_at.cmp(&b.created_at))
            .then(a.id.cmp(&b.id))
    });
    ready.into_iter().map(Issue::row).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::beads::adapter;
    use serde_json::json;

    fn issues(rows: serde_json::Value) -> Vec<Arc<Issue>> {
        let rows: Vec<serde_json::Value> = rows
            .as_array()
            .expect("array")
            .iter()
            .enumerate()
            .map(|(n, row)| {
                let mut row = row.clone();
                let obj = row.as_object_mut().expect("object");
                obj.entry("title").or_insert(json!("t"));
                obj.entry("status").or_insert(json!("open"));
                obj.entry("priority").or_insert(json!(2));
                obj.entry("issue_type").or_insert(json!("task"));
                obj.entry("created_at")
                    .or_insert(json!(format!("2026-12-01T00:00:{n:02}Z")));
                row
            })
            .collect();
        adapter::parse_issues(json!({"data": rows}))
            .expect("parse")
            .into_iter()
            .map(Arc::new)
            .collect()
    }

    fn dep(target: &str, kind: &str) -> serde_json::Value {
        json!({"depends_on_id": target, "type": kind})
    }

    fn sorted(set: HashSet<String>) -> Vec<String> {
        let mut ids: Vec<String> = set.into_iter().collect();
        ids.sort();
        ids
    }

    #[test]
    fn open_blocker_blocks_closed_and_pinned_do_not() {
        let all = issues(json!([
            {"id": "a"},
            {"id": "b", "dependencies": [dep("a", "blocks")]},
            {"id": "c", "status": "closed"},
            {"id": "d", "dependencies": [dep("c", "blocks")]},
            {"id": "e", "status": "pinned"},
            {"id": "f", "dependencies": [dep("e", "conditional-blocks")]},
            {"id": "g", "dependencies": [dep("a", "related")]},
            {"id": "h", "dependencies": [dep("missing", "blocks")]},
        ]));
        assert_eq!(sorted(blocked_ids(&all)), vec!["b"]);
    }

    #[test]
    fn a_blocked_epic_darkens_its_children_and_grandchildren() {
        let all = issues(json!([
            {"id": "x"},
            {"id": "epic", "issue_type": "epic", "dependencies": [dep("x", "blocks")]},
            {"id": "child", "dependencies": [dep("epic", "parent-child")]},
            {"id": "grand", "dependencies": [dep("child", "parent-child")]},
        ]));
        assert_eq!(sorted(blocked_ids(&all)), vec!["child", "epic", "grand"]);
    }

    #[test]
    fn a_close_gate_epic_does_not_darken_its_children() {
        // The epic waits for its own children: they must stay ready.
        let all = issues(json!([
            {"id": "epic", "issue_type": "epic",
             "dependencies": [dep("c1", "blocks"), dep("c2", "blocks")]},
            {"id": "c1", "dependencies": [dep("epic", "parent-child")]},
            {"id": "c2", "dependencies": [dep("epic", "parent-child")]},
            {"id": "g", "dependencies": [dep("c1", "parent-child")]},
        ]));
        assert_eq!(sorted(blocked_ids(&all)), vec!["epic"]);
        let ready: Vec<String> = ready_rows(&all, Utc::now())
            .into_iter()
            .map(|r| r.id)
            .collect();
        assert_eq!(ready, vec!["c1", "c2", "g"]);
    }

    #[test]
    fn a_close_gate_under_a_blocked_epic_darkens_after_all() {
        let all = issues(json!([
            {"id": "x"},
            {"id": "top", "issue_type": "epic", "dependencies": [dep("x", "blocks")]},
            {"id": "gate", "issue_type": "epic",
             "dependencies": [dep("top", "parent-child"), dep("c", "blocks")]},
            {"id": "c", "dependencies": [dep("gate", "parent-child")]},
        ]));
        assert_eq!(sorted(blocked_ids(&all)), vec!["c", "gate", "top"]);
    }

    #[test]
    fn ready_leaves_out_deferred_children_of_deferred_and_infra_types() {
        let later = "2999-01-01T00:00:00Z";
        let all = issues(json!([
            {"id": "p2", "priority": 2},
            {"id": "p0", "priority": 0},
            {"id": "wip", "status": "in_progress", "priority": 1},
            {"id": "manual", "status": "blocked"},
            {"id": "frozen", "status": "deferred"},
            {"id": "later", "defer_until": later},
            {"id": "kid", "dependencies": [dep("later", "parent-child")]},
            {"id": "past", "defer_until": "2000-01-01T00:00:00Z"},
            {"id": "gate", "issue_type": "gate"},
            {"id": "done", "status": "closed"},
        ]));
        let ready: Vec<String> = ready_rows(&all, Utc::now())
            .into_iter()
            .map(|r| r.id)
            .collect();
        assert_eq!(ready, vec!["p0", "p2", "past"]);
    }

    #[test]
    fn what_the_snapshot_cannot_decide_goes_to_bd() {
        assert_eq!(unsupported(&issues(json!([{"id": "a"}]))), None);
        assert_eq!(
            unsupported(&issues(json!([{"id": "a", "status": "review"}]))),
            Some("custom status")
        );
        assert_eq!(
            unsupported(&issues(
                json!([{"id": "a", "dependencies": [dep("b", "waits-for")]}])
            )),
            Some("waits-for gate")
        );
        assert_eq!(
            unsupported(&issues(json!([{"id": "a", "issue_type": "agent"}]))),
            Some("custom type")
        );
        // A blocker the list hides (an open gate) is not known here.
        assert_eq!(
            unsupported(&issues(
                json!([{"id": "a", "dependencies": [dep("gate-1", "blocks")]}])
            )),
            Some("blocker outside the list")
        );
        assert_eq!(
            unsupported(&issues(json!([
                {"id": "a", "dependencies": [dep("b", "blocks")]},
                {"id": "b"}
            ]))),
            None
        );
        // A closed issue decides nothing.
        assert_eq!(
            unsupported(&issues(
                json!([{"id": "a", "status": "closed", "issue_type": "rig"}])
            )),
            None
        );
    }
}
