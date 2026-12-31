//! Facets and shared counts of a workspace (Collier-Native-01 E05).
//!
//! Label, assignee and status counts are kept once per watcher
//! snapshot and updated incrementally: a delta subtracts the old
//! contribution of every changed or deleted issue and adds the new
//! one, so a single change never rescans the workspace. They travel
//! with the watcher batch ([`Facets`], together with the revision) and
//! through [`bd_facets`] for a first read. The UI only sorts them by
//! locale and keeps its selection; it holds no counter of its own.

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use serde::Serialize;
use specta::Type;

use crate::beads::summary::{self, SummarySource, WorkspaceSummary};
use crate::beads::types::{AssigneeWithCount, LabelWithCount};
use crate::beads::{BdResult, Issue};

/// Counts kept beside a snapshot. Keys with a count of 0 are removed,
/// so the last issue losing a label also removes the label.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FacetCounts {
    labels: BTreeMap<String, u32>,
    assignees: BTreeMap<String, u32>,
    statuses: BTreeMap<String, u32>,
}

fn bump(map: &mut BTreeMap<String, u32>, key: &str, up: bool) {
    if up {
        *map.entry(key.to_string()).or_insert(0) += 1;
    } else if let Some(count) = map.get_mut(key) {
        *count = count.saturating_sub(1);
        if *count == 0 {
            map.remove(key);
        }
    }
}

impl FacetCounts {
    /// Full count, once per baseline.
    pub fn of<'a>(issues: impl IntoIterator<Item = &'a Issue>) -> Self {
        let mut counts = Self::default();
        for issue in issues {
            counts.add(issue);
        }
        counts
    }

    pub fn add(&mut self, issue: &Issue) {
        self.apply(issue, true);
    }

    pub fn remove(&mut self, issue: &Issue) {
        self.apply(issue, false);
    }

    fn apply(&mut self, issue: &Issue, up: bool) {
        // A label listed twice on one issue counts once.
        let names: BTreeSet<&str> = issue.labels.iter().map(|l| l.name.as_str()).collect();
        for name in names {
            bump(&mut self.labels, name, up);
        }
        if let Some(assignee) = issue.assignee.as_deref().filter(|a| !a.is_empty()) {
            bump(&mut self.assignees, assignee, up);
        }
        bump(&mut self.statuses, &issue.status, up);
    }

    /// Status counts, taken now.
    pub fn summary(&self) -> WorkspaceSummary {
        summary::from_counts(self.statuses.clone(), SummarySource::Watcher)
    }

    /// The wire form for `revision`.
    pub fn to_wire(&self, revision: Option<u32>) -> Facets {
        let mut summary = self.summary();
        // Equal counts must give equal payloads (the UI keeps their
        // references), so no timestamp here: the revision dates them.
        summary.taken_at_ms = 0.0;
        Facets {
            revision,
            labels: self
                .labels
                .iter()
                .map(|(label, &count)| LabelWithCount {
                    label: label.clone(),
                    count,
                })
                .collect(),
            assignees: self
                .assignees
                .iter()
                .map(|(assignee, &count)| AssigneeWithCount {
                    assignee: assignee.clone(),
                    count,
                })
                .collect(),
            summary,
        }
    }
}

/// Facets of a workspace as the UI receives them. Lists are in byte
/// order; the UI sorts them for its locale.
#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Facets {
    /// The watcher revision they belong to; `None` for a cold read.
    pub revision: Option<u32>,
    pub labels: Vec<LabelWithCount>,
    pub assignees: Vec<AssigneeWithCount>,
    /// Status counts (open, in progress, blocked, closed, active).
    pub summary: WorkspaceSummary,
}

/// Facets of `cwd`: from the watcher snapshot when it covers `cwd`,
/// otherwise from one full read.
#[tauri::command]
pub async fn bd_facets(
    state: tauri::State<'_, crate::beads::watcher::WatcherState>,
    cwd: String,
) -> BdResult<Facets> {
    if let Some(view) = state.view_or_next_read(&cwd).await {
        return Ok(view.facets().to_wire(Some(view.revision)));
    }
    let issues = crate::beads::insights::read_issues(Path::new(&cwd)).await?;
    let mut facets = FacetCounts::of(issues.iter().map(|issue| &**issue)).to_wire(None);
    facets.summary.source = SummarySource::List;
    Ok(facets)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::beads::Label;

    fn issue(id: &str, status: &str, assignee: Option<&str>, labels: &[&str]) -> Issue {
        let mut issue = Issue::test_default(id, id, status.to_string());
        issue.assignee = assignee.map(str::to_string);
        issue.labels = labels
            .iter()
            .map(|name| Label {
                name: (*name).to_string(),
                color: None,
            })
            .collect();
        issue
    }

    #[test]
    fn counts_labels_assignees_and_statuses() {
        let issues = [
            issue("a", "open", Some("ada"), &["ui", "bug", "ui"]),
            issue("b", "closed", Some("ada"), &["ui"]),
            issue("c", "in_progress", None, &[]),
            issue("d", "review", Some(""), &["bug"]),
        ];
        let facets = FacetCounts::of(&issues).to_wire(Some(3));
        assert_eq!(facets.revision, Some(3));
        let labels: Vec<_> = facets
            .labels
            .iter()
            .map(|l| (l.label.as_str(), l.count))
            .collect();
        assert_eq!(labels, [("bug", 2), ("ui", 2)]);
        let assignees: Vec<_> = facets
            .assignees
            .iter()
            .map(|a| (a.assignee.as_str(), a.count))
            .collect();
        assert_eq!(assignees, [("ada", 2)]);
        assert_eq!(facets.summary.total, 4);
        assert_eq!(facets.summary.closed, 1);
        assert_eq!(facets.summary.active, 3);
        assert_eq!(facets.summary.taken_at_ms, 0.0);
    }

    #[test]
    fn removing_the_last_use_drops_the_entry() {
        let a = issue("a", "open", Some("ada"), &["solo"]);
        let mut counts = FacetCounts::of([&a]);
        counts.remove(&a);
        assert_eq!(counts, FacetCounts::default());
        let wire = counts.to_wire(None);
        assert!(wire.labels.is_empty());
        assert!(wire.assignees.is_empty());
        assert_eq!(wire.summary.total, 0);
    }

    /// Deterministic generator (no external crate): create, change and
    /// delete sequences, compared with a full recount after each step.
    #[test]
    fn incremental_updates_match_a_full_recount() {
        let mut seed: u64 = 0x5eed;
        let mut next = move |n: u64| {
            seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
            (seed >> 33) % n
        };
        let statuses = ["open", "in_progress", "blocked", "closed", "review"];
        let names = ["ui", "bug", "infra", "docs", "Ünicode", "ui"];
        let people = [None, Some("ada"), Some("bob"), Some(""), Some("Ada")];
        let make = |id: usize, next: &mut dyn FnMut(u64) -> u64| {
            let count = next(4) as usize;
            let labels: Vec<&str> = (0..count).map(|_| names[next(6) as usize]).collect();
            issue(
                &format!("i{id}"),
                statuses[next(5) as usize],
                people[next(5) as usize],
                &labels,
            )
        };
        let mut issues: Vec<Issue> = (0..40).map(|i| make(i, &mut next)).collect();
        let mut counts = FacetCounts::of(&issues);
        let mut created = 40;
        for _ in 0..2_000 {
            match next(3) {
                0 => {
                    let fresh = make(created, &mut next);
                    created += 1;
                    counts.add(&fresh);
                    issues.push(fresh);
                }
                1 if !issues.is_empty() => {
                    let at = next(issues.len() as u64) as usize;
                    let changed = make(at, &mut next);
                    counts.remove(&issues[at]);
                    counts.add(&changed);
                    issues[at] = changed;
                }
                _ if !issues.is_empty() => {
                    let at = next(issues.len() as u64) as usize;
                    let gone = issues.swap_remove(at);
                    counts.remove(&gone);
                }
                _ => {}
            }
            assert_eq!(counts, FacetCounts::of(&issues));
        }
        // Reset: a fresh baseline equals the running counts.
        assert_eq!(
            counts.to_wire(Some(1)),
            FacetCounts::of(&issues).to_wire(Some(1))
        );
    }
}
