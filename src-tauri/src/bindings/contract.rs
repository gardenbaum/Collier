//! Contract samples (Native-02 A2): what serde really sends for the
//! IPC types, written as TypeScript that must satisfy the generated
//! bindings.
//!
//! `src/lib/bindings.ts` says what specta believes a type looks like;
//! serde decides what goes over the wire. When the two differ (a
//! custom `Serialize`, a `serde(with)`, a hand-written `Type`), the
//! frontend compiles against a shape it never receives. This module
//! serialises populated values and writes them to
//! `src/lib/ipc-contract.generated.test.ts` as `{...} satisfies T`:
//! `bun run typecheck` then fails on every difference, including a
//! field serde sends and the bindings don't know.
//!
//! `bun run rust:bindings` regenerates the file; a test fails when the
//! committed one is out of date. Input types (`UpdateInput`,
//! `ListFilters`) are read back from the sample, so the shape the
//! frontend may send is one Rust accepts.

use std::sync::Arc;

use chrono::{TimeZone, Utc};
use serde::Serialize;

use crate::beads::watch_batch::{self, Snapshot};
use crate::beads::{Dependency, DependencyType, Issue, IssuePriority, IssueType, Label};
use crate::bindings::types::{ListFilters, UpdateInput};

/// Where the samples are committed, relative to `src-tauri/`.
pub const SAMPLES_PATH: &str = "../src/lib/ipc-contract.generated.test.ts";

/// An issue with every field set.
fn full_issue(id: &str) -> Issue {
    let at = |day| Utc.with_ymd_and_hms(2026, 1, day, 8, 30, 0).single();
    let mut issue = Issue::test_default(id, "Contract sample", "in_progress".to_string());
    issue.priority = IssuePriority::P1;
    issue.issue_type = IssueType::Feature;
    issue.updated_at = at(2);
    issue.closed_at = at(3);
    issue.description = Some("Description".to_string());
    issue.owner = Some("ada@example.com".to_string());
    issue.assignee = Some("ada".to_string());
    issue.labels = vec![
        Label {
            name: "ui".to_string(),
            color: Some("#ff0000".to_string()),
        },
        Label {
            name: "plain".to_string(),
            color: None,
        },
    ];
    issue.dependencies = vec![Dependency {
        dependency_id: "c-0".to_string(),
        dependency_type: DependencyType::Blocks,
        blocked_by: Some(true),
    }];
    issue.dependents = vec![Dependency {
        dependency_id: "c-9".to_string(),
        dependency_type: DependencyType::ParentChild,
        blocked_by: None,
    }];
    issue.dependency_count = 1;
    issue.dependent_count = 1;
    issue.comment_count = 2;
    issue.parent = Some("c-epic".to_string());
    issue.acceptance_criteria = Some("Accepted".to_string());
    issue.notes = Some("Notes".to_string());
    issue.design = Some("Design".to_string());
    issue.external_ref = Some("gh-1".to_string());
    issue.due_at = at(4);
    issue.defer_until = at(5);
    issue.lease_expires_at = at(6);
    issue.heartbeat_at = at(7);
    issue
}

fn update_input() -> UpdateInput {
    UpdateInput {
        title: Some("Title".to_string()),
        description: Some("Description".to_string()),
        issue_type: Some(IssueType::Bug),
        priority: Some(IssuePriority::P0),
        status: Some("open".to_string()),
        assignee: Some("ada".to_string()),
        external_ref: Some("gh-1".to_string()),
        acceptance_criteria: Some("Accepted".to_string()),
        design: Some("Design".to_string()),
        notes: Some("Notes".to_string()),
        claim: Some(true),
        due: Some("2026-02-01".to_string()),
        defer: Some("2026-01-15".to_string()),
        take_over: Some(true),
    }
}

fn list_filters() -> ListFilters {
    ListFilters {
        status: Some(vec!["open".to_string(), "review".to_string()]),
        priority: Some(vec![IssuePriority::P0, IssuePriority::P4]),
        issue_type: Some(vec![IssueType::Bug, IssueType::Epic]),
        labels: Some(vec!["ui".to_string()]),
        assignees: Some(vec!["ada".to_string()]),
        search: Some("needle".to_string()),
        limit: Some(50),
    }
}

/// A baseline, a delta that creates, updates, deletes and reorders,
/// and a store batch.
fn batches() -> [watch_batch::WatcherBatch; 3] {
    let none: Option<&Arc<Snapshot>> = None;
    let first = watch_batch::fold(
        none,
        1,
        "/repo",
        vec![full_issue("c-1"), full_issue("c-2")],
        false,
    );
    let mut changed = full_issue("c-1");
    changed.title = "Renamed".to_string();
    changed.assignee = None;
    let second = watch_batch::fold(
        Some(&first.snapshot),
        1,
        "/repo",
        vec![full_issue("c-3"), changed.clone()],
        false,
    );
    let third = watch_batch::fold(
        Some(&second.snapshot),
        1,
        "/repo",
        vec![full_issue("c-3"), changed],
        true,
    );
    let [baseline, mut delta, store] =
        [first, second, third].map(|folded| folded.batch.expect("every fold sends a batch"));
    // A batch behind which a read stands says when its stages happened.
    delta.timing = Some(watch_batch::BatchTiming {
        requested_at: 1_780_000_000_000,
        read_started_at: 1_780_000_000_010,
        read_finished_at: 1_780_000_000_410,
        sent_at: 1_780_000_000_415,
    });
    [baseline, delta, store]
}

fn sample<T: Serialize>(name: &str, ty: &str, value: &T) -> String {
    let json = serde_json::to_string_pretty(value).expect("sample serialises");
    format!("const {name} = {json} satisfies {ty}\n\n")
}

/// The generated file.
pub fn samples_ts() -> String {
    let issue = full_issue("c-1");
    let [baseline, delta, store] = batches();
    let mut out = String::from(
        "// Generated by `bun run rust:bindings` (src-tauri/src/bindings/contract.rs).\n\
         // Do not edit. What serde sends for the IPC types; `tsc` checks each\n\
         // sample against the generated bindings.\n\
         import { expect, it } from 'vitest'\n\
         import type {\n  Issue,\n  IssueRow,\n  ListFilters,\n  UpdateInput,\n  WatcherBatch,\n} from './bindings'\n\n",
    );
    out += &sample("issueDetail", "Issue", &issue);
    out += &sample("issueRow", "IssueRow", &issue.row());
    out += &sample("batchBaseline", "WatcherBatch", &baseline);
    out += &sample("batchDelta", "WatcherBatch", &delta);
    out += &sample("batchStore", "WatcherBatch", &store);
    out += &sample("updateInput", "UpdateInput", &update_input());
    out += &sample("listFilters", "ListFilters", &list_filters());
    out += "it('holds a sample of every IPC type under contract', () => {\n  expect([\n    issueDetail.id,\n    issueRow.id,\n    batchBaseline.kind,\n    batchDelta.kind,\n    batchStore.kind,\n    updateInput.priority,\n    listFilters.limit,\n  ]).toEqual(['c-1', 'c-1', 'baseline', 'delta', 'store', 0, 50])\n})\n";
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn committed_contract_samples_match_the_rust_types() {
        let committed = std::fs::read_to_string(SAMPLES_PATH).unwrap_or_default();
        assert!(
            committed == samples_ts(),
            "{SAMPLES_PATH} is out of date. Run `bun run rust:bindings`."
        );
    }

    /// The delta sample exercises every optional part of a batch.
    #[test]
    fn the_delta_sample_is_fully_populated() {
        let [baseline, delta, store] = batches();
        assert_eq!(baseline.kind, watch_batch::BatchKind::Baseline);
        assert_eq!(delta.kind, watch_batch::BatchKind::Delta);
        assert_eq!(store.kind, watch_batch::BatchKind::Store);
        assert_eq!(delta.created, ["c-3"]);
        assert_eq!(delta.deleted, ["c-2"]);
        assert!(delta.order.is_some(), "a created row that sorts first");
        assert!(!delta.activity.is_empty());
        assert!(delta.facets.is_some());
        assert!(delta.timing.is_some());
    }

    /// What the frontend may send is what Rust reads.
    #[test]
    fn input_samples_read_back_unchanged() {
        let update = serde_json::to_value(update_input()).expect("serialise");
        let back: UpdateInput = serde_json::from_value(update.clone()).expect("read back");
        assert_eq!(serde_json::to_value(back).expect("serialise"), update);

        let filters = serde_json::to_value(list_filters()).expect("serialise");
        let back: ListFilters = serde_json::from_value(filters.clone()).expect("read back");
        assert_eq!(serde_json::to_value(back).expect("serialise"), filters);
    }

    /// A priority outside the contract is refused, not guessed.
    #[test]
    fn inputs_refuse_the_old_priority_spelling() {
        let mut update = serde_json::to_value(update_input()).expect("serialise");
        update["priority"] = serde_json::json!("P1");
        assert!(serde_json::from_value::<UpdateInput>(update).is_err());
    }

    /// Writes the samples: part of `bun run rust:bindings`.
    #[test]
    #[ignore = "writes src/lib/ipc-contract.generated.test.ts; run via bun run rust:bindings"]
    fn export_bindings_contract_samples() {
        std::fs::write(SAMPLES_PATH, samples_ts()).expect("write contract samples");
    }
}
