//! `bd_graph` — return the whole dependency graph in one call.
//!
//! M3 R7 (see `docs/specs/m3-depgraph.md`). One `bd list --all --json`
//! call gives us every issue + its `dependencies` array (the bd CLI
//! 1.0.5 emits the full dep list on the list envelope, not just on
//! `bd show` — see the integration tests in `tests/fixture.rs` for
//! the documented shape). We turn each issue into one `GraphNode`
//! and each row of its `dependencies` array into one `GraphEdge`,
//! then hand both vectors back to the frontend. No N+1 fan-out.
//!
//! Why a dedicated command instead of letting the frontend walk
//! `bd_list` + `bd_show` itself:
//!
//! 1. **One IPC round-trip** — the React `DepGraphView` renders
//!    after a single `commands.bdGraph(cwd)` call. The alternative
//!    is 1 + N invokes, each gated by Tauri's subprocess budget.
//! 2. **Atomic snapshot** — the graph reflects one bd read, not
//!    a sequence of reads that could interleave with a watcher
//!    update (e.g. an issue created/deleted mid-fetch).
//! 3. **Smaller payload** — the frontend only needs id + title +
//!    status + priority + issue_type per node, not the full Issue
//!    (no description, owner, labels, timestamps, parent, etc.).
//!    A 500-issue workspace serialises to a few KB instead of the
//!    ~100KB a full `Vec<Issue>` round-trip would cost.

use std::collections::BTreeMap;
use std::path::PathBuf;

use crate::beads::{adapter, BdResult, DependencyType, Graph, GraphEdge, GraphNode, Issue};

/// Read the complete issue list (`adapter::FULL_LIST_ARGV`) in `cwd` and return a `Graph` with
/// one node per issue and one edge per `Dependency` row.
///
/// Edge direction follows `Dependency` semantics: each edge points
/// from the dependent issue (the enclosing `Issue.id`) TO the
/// issue being depended on (`Dependency.dependency_id`). The
/// frontend reverses this for arrow rendering when it wants
/// "X blocks Y" semantics.
///
/// With an active watcher for `cwd` the graph comes from its snapshot
/// (D06), without a bd call. The critical path is computed here too
/// (D05), once per graph; focus and "hide closed" stay local filters
/// in the frontend.
#[tauri::command]
pub async fn bd_graph(
    state: tauri::State<'_, crate::beads::watcher::WatcherState>,
    cwd: String,
) -> BdResult<Graph> {
    if let Some(view) = state.view_or_next_read(&cwd).await {
        return tauri::async_runtime::spawn_blocking(move || {
            build_graph(view.rows().iter().map(|issue| &**issue))
        })
        .await
        .map_err(|e| crate::beads::BdError::IoError {
            message: format!("graph task failed: {e}"),
        });
    }
    let path = PathBuf::from(&cwd);
    let issues = adapter::source_for(&path)
        .all(&path, adapter::Lane::Interactive)
        .await?;
    Ok(build_graph(issues.iter()))
}

/// Nodes, edges and the critical path of `issues`.
pub fn build_graph<'a>(issues: impl IntoIterator<Item = &'a Issue>) -> Graph {
    // De-dupe nodes by id via BTreeMap for stable iteration order
    // (BTreeMap = sorted by key = deterministic across runs of the
    // same fixture, which the E2E spec depends on). The bd CLI may
    // occasionally emit the same issue twice on transient race
    // conditions; we silently keep the last write, which is fine
    // because all duplicates carry the same id.
    let mut by_id: BTreeMap<&str, &Issue> = BTreeMap::new();
    for issue in issues {
        by_id.insert(issue.id.as_str(), issue);
    }

    let nodes: Vec<GraphNode> = by_id
        .values()
        .map(|issue| GraphNode {
            id: issue.id.clone(),
            title: issue.title.clone(),
            status: issue.status.clone(),
            priority: issue.priority,
            issue_type: issue.issue_type,
        })
        .collect();

    // Edges: walk each issue's `dependencies` Vec and emit one
    // GraphEdge per row, regardless of whether the target exists
    // in the same fixture. An orphan edge (target not in `nodes`)
    // is benign for layout — dagre drops nodes that aren't in its
    // graph — and surfacing it lets the UI show "missing target"
    // styling if it ever wants to.
    let mut edges: Vec<GraphEdge> = Vec::new();
    for issue in by_id.values() {
        for dep in &issue.dependencies {
            edges.push(GraphEdge {
                source: issue.id.clone(),
                target: dep.dependency_id.clone(),
                dep_type: dep.dependency_type,
            });
        }
    }

    let critical_path = critical_path(&nodes, &edges);
    Graph {
        nodes,
        edges,
        critical_path,
    }
}

/// Edges that make one issue wait for another.
pub fn is_blocker(dep_type: DependencyType) -> bool {
    matches!(
        dep_type,
        DependencyType::Blocks | DependencyType::ConditionalBlocks | DependencyType::WaitsFor
    )
}

/// The longest chain of blocker edges between open issues, by number
/// of issues, from the first blocker to the last blocked issue (D05).
///
/// Iterative (Kahn's order plus one forward pass), so a chain of any
/// length can't overflow the stack. Closed issues, self links, edges
/// to missing issues and non-blocker kinds (parent-child, related, …)
/// don't extend a path. Issues in a cycle (bd refuses one, a sync can
/// merge one in) and everything waiting on them are left out. Ties go
/// to the chain whose first issue has the smaller id, then to the
/// smaller last id. Empty when no open issue blocks another.
pub fn critical_path(nodes: &[GraphNode], edges: &[GraphEdge]) -> Vec<String> {
    use std::cmp::Reverse;
    use std::collections::{BinaryHeap, HashMap};

    let open: Vec<&str> = nodes
        .iter()
        .filter(|n| n.status != crate::beads::ISSUE_STATUS_CLOSED)
        .map(|n| n.id.as_str())
        .collect();
    let index: HashMap<&str, usize> = open.iter().enumerate().map(|(i, id)| (*id, i)).collect();
    let mut blocks: Vec<Vec<usize>> = vec![Vec::new(); open.len()];
    let mut indegree = vec![0usize; open.len()];
    for edge in edges {
        if !is_blocker(edge.dep_type) {
            continue;
        }
        // bd's orientation: `source` depends on `target`.
        let (Some(&blocker), Some(&blocked)) = (
            index.get(edge.target.as_str()),
            index.get(edge.source.as_str()),
        ) else {
            continue;
        };
        if blocker == blocked {
            continue;
        }
        blocks[blocker].push(blocked);
        indegree[blocked] += 1;
    }

    // Kahn's order, smallest id first; a cycle never reaches 0.
    let mut ready: BinaryHeap<Reverse<(&str, usize)>> = indegree
        .iter()
        .enumerate()
        .filter(|(_, d)| **d == 0)
        .map(|(i, _)| Reverse((open[i], i)))
        .collect();
    let mut order = Vec::with_capacity(open.len());
    while let Some(Reverse((_, i))) = ready.pop() {
        order.push(i);
        for &next in &blocks[i] {
            indegree[next] -= 1;
            if indegree[next] == 0 {
                ready.push(Reverse((open[next], next)));
            }
        }
    }

    // Longest chain ending at each issue, with the chain's first id.
    let mut length = vec![0usize; open.len()];
    let mut start = vec![usize::MAX; open.len()];
    let mut previous = vec![usize::MAX; open.len()];
    for &i in &order {
        length[i] = 1;
        start[i] = i;
    }
    for &i in &order {
        for &next in &blocks[i] {
            let better = length[i] + 1 > length[next]
                || (length[i] + 1 == length[next] && open[start[i]] < open[start[next]]);
            if length[next] != 0 && better {
                length[next] = length[i] + 1;
                start[next] = start[i];
                previous[next] = i;
            }
        }
    }

    let end = order
        .iter()
        .copied()
        .filter(|&i| length[i] > 1)
        .max_by(|&a, &b| {
            length[a]
                .cmp(&length[b])
                .then_with(|| open[start[b]].cmp(open[start[a]]))
                .then_with(|| open[b].cmp(open[a]))
        });
    let Some(mut cursor) = end else {
        return Vec::new();
    };
    let mut path = vec![open[cursor].to_owned()];
    while previous[cursor] != usize::MAX {
        cursor = previous[cursor];
        path.push(open[cursor].to_owned());
    }
    path.reverse();
    path
}

#[cfg(test)]
mod tests {
    // Unit tests for the bd→Graph mapping live in `tests/graph.rs`
    // (integration test) so they can run against a real `bd` via
    // the production `run_bd` path. The pure function here is
    // small enough that an end-to-end test covers every branch
    // (empty nodes, single node, multi-edge chain, parent-child,
    // unknown target).

    use super::*;

    fn node(id: &str, status: &str) -> GraphNode {
        GraphNode {
            id: id.to_owned(),
            title: id.to_owned(),
            status: status.to_owned(),
            priority: crate::beads::IssuePriority::P2,
            issue_type: crate::beads::IssueType::Task,
        }
    }

    fn open(ids: &[&str]) -> Vec<GraphNode> {
        ids.iter().map(|id| node(id, "open")).collect()
    }

    /// `source` depends on `target` (bd's orientation).
    fn dep(source: &str, target: &str, dep_type: DependencyType) -> GraphEdge {
        GraphEdge {
            source: source.to_owned(),
            target: target.to_owned(),
            dep_type,
        }
    }

    fn blocks(source: &str, target: &str) -> GraphEdge {
        dep(source, target, DependencyType::Blocks)
    }

    #[test]
    fn finds_the_longest_chain_of_open_blockers() {
        let nodes = open(&["a", "b", "c", "d", "x", "y"]);
        let edges = vec![
            blocks("b", "a"),
            dep("c", "b", DependencyType::WaitsFor),
            dep("d", "c", DependencyType::ConditionalBlocks),
            blocks("y", "x"),
            dep("d", "x", DependencyType::ParentChild),
        ];
        assert_eq!(critical_path(&nodes, &edges), vec!["a", "b", "c", "d"]);
    }

    #[test]
    fn ignores_closed_issues_self_links_missing_targets_and_cycles() {
        let mut nodes = open(&["a", "c", "p", "q", "r"]);
        nodes.push(node("b", "closed"));
        let edges = vec![
            blocks("b", "a"),
            blocks("c", "b"),
            blocks("a", "a"),
            blocks("q", "p"),
            blocks("p", "q"),
            blocks("r", "q"),
            blocks("r", "ghost"),
            dep("c", "a", DependencyType::Related),
        ];
        assert!(critical_path(&nodes, &edges).is_empty());
    }

    #[test]
    fn breaks_ties_by_the_smaller_starting_id_whatever_the_input_order() {
        let edges = vec![blocks("n", "m"), blocks("b", "a")];
        assert_eq!(
            critical_path(&open(&["m", "n", "a", "b"]), &edges),
            vec!["a", "b"]
        );
        let reversed: Vec<_> = edges.iter().rev().cloned().collect();
        assert_eq!(
            critical_path(&open(&["b", "a", "n", "m"]), &reversed),
            vec!["a", "b"]
        );
        // Two chains into one issue: the one from the smaller start.
        let edges = vec![
            blocks("z", "y"),
            blocks("z", "c"),
            blocks("y", "x"),
            blocks("c", "b"),
        ];
        assert_eq!(
            critical_path(&open(&["b", "c", "x", "y", "z"]), &edges),
            vec!["b", "c", "z"]
        );
    }

    #[test]
    fn a_chain_of_ten_thousand_issues_does_not_overflow() {
        let ids: Vec<String> = (0..10_000).map(|i| format!("c-{i:05}")).collect();
        let nodes: Vec<GraphNode> = ids.iter().map(|id| node(id, "open")).collect();
        let edges: Vec<GraphEdge> = ids.windows(2).map(|w| blocks(&w[1], &w[0])).collect();
        let started = std::time::Instant::now();
        let path = critical_path(&nodes, &edges);
        assert_eq!(path.len(), 10_000);
        assert_eq!(path.first().map(String::as_str), Some("c-00000"));
        eprintln!("chain 10k: {:?}", started.elapsed());
    }

    #[test]
    fn wide_graphs_and_large_cycles_finish() {
        // One blocker in front of 10'000 issues: a path of two.
        let mut nodes = open(&["root"]);
        let mut edges = Vec::new();
        for i in 0..10_000 {
            let id = format!("w-{i:05}");
            edges.push(blocks(&id, "root"));
            nodes.push(node(&id, "open"));
        }
        let started = std::time::Instant::now();
        assert_eq!(critical_path(&nodes, &edges), vec!["root", "w-00000"]);
        // A 10'000-issue cycle: nothing is a path.
        let ids: Vec<String> = (0..10_000).map(|i| format!("r-{i:05}")).collect();
        let nodes: Vec<GraphNode> = ids.iter().map(|id| node(id, "open")).collect();
        let mut edges: Vec<GraphEdge> = ids.windows(2).map(|w| blocks(&w[1], &w[0])).collect();
        edges.push(blocks(&ids[0], &ids[9_999]));
        assert!(critical_path(&nodes, &edges).is_empty());
        eprintln!("wide + cycle: {:?}", started.elapsed());
    }

    #[test]
    fn build_graph_dedupes_nodes_and_adds_the_path() {
        let mut a = Issue::test_default("a", "A", "open".to_string());
        let mut b = Issue::test_default("b", "B", "open".to_string());
        a.dependencies.clear();
        b.dependencies = vec![crate::beads::Dependency {
            dependency_id: "a".into(),
            dependency_type: DependencyType::Blocks,
            blocked_by: None,
        }];
        let graph = build_graph([&b, &a, &b]);
        let ids: Vec<_> = graph.nodes.iter().map(|n| n.id.as_str()).collect();
        assert_eq!(ids, vec!["a", "b"]);
        assert_eq!(graph.critical_path, vec!["a", "b"]);
    }

    /// Sanity: the public types serialise with camelCase keys so
    /// the specta-generated TypeScript bridge sees `source` /
    /// `target` / `depType`, not the Rust snake_case. Catches a
    /// accidental `#[serde(rename_all = "snake_case")]` typo that
    /// would otherwise break the React `DepGraphView` rendering
    /// at runtime (the TypeScript type would lie about the shape).
    #[test]
    fn graph_types_use_camel_case_wire_format() {
        let node = GraphNode {
            id: "n1".to_string(),
            title: "T".to_string(),
            status: crate::beads::ISSUE_STATUS_OPEN.to_string(),
            priority: crate::beads::IssuePriority::P1,
            issue_type: crate::beads::IssueType::Task,
        };
        let edge = GraphEdge {
            source: "s".to_string(),
            target: "t".to_string(),
            dep_type: crate::beads::DependencyType::Blocks,
        };
        let graph = Graph {
            nodes: vec![node],
            edges: vec![edge],
            critical_path: Vec::new(),
        };
        let json = serde_json::to_value(&graph).expect("serialize");
        let node_json = json
            .get("nodes")
            .and_then(|v| v.as_array())
            .expect("nodes array");
        let edge_json = json
            .get("edges")
            .and_then(|v| v.as_array())
            .expect("edges array");
        let first_node = node_json.first().expect("first node");
        // camelCase keys the React component expects:
        assert!(
            first_node.get("issueType").is_some(),
            "expected issueType key"
        );
        assert!(
            first_node.get("issue_type").is_none(),
            "rust field must rename to camelCase on the wire"
        );
        let first_edge = edge_json.first().expect("first edge");
        assert!(first_edge.get("depType").is_some(), "expected depType key");
        assert!(
            first_edge.get("dep_type").is_none(),
            "rust field must rename to camelCase on the wire"
        );
    }
}
