//! Agent and attention rules (Collier-Native-01 D04).
//!
//! One deterministic evaluation over the active watcher's snapshot
//! (D06) answers what the Agents view and «Braucht dich» (view and
//! sidebar counter) show, so both agree for the same revision:
//!
//! - an "agent" is an assignee with work `in_progress` (bd has no
//!   agent notion; an assignee alone is no running agent, it only
//!   gets ready work listed as "next");
//! - a claim is orphaned when its bd 1.4 lease expired (`lease_expires_at`
//!   in the past); a claim without a lease (taken on another machine,
//!   or by a plain `bd update`) is orphaned when it is untouched for at
//!   least `orphan_hours` (reaching the threshold exactly counts);
//! - an issue needs attention when it is `blocked` for at least
//!   `stale_blocked_days` whole days, its claim is orphaned, or it is
//!   overdue (`due_at` passed and the issue is not closed);
//! - ready work comes from `bd ready` (the caller passes its ids, so
//!   no bd call runs here), grouped by epic when nobody holds it.
//!
//! "Touched" is the newer of `updated_at` and `heartbeat_at`, else
//! `created_at` (bd always sets it).
//! A timestamp in the future counts as touched now (0 hours).
//!
//! The answer carries issue ids, never issues: the frontend resolves
//! them against the dataset it already holds.

use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::sync::Arc;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::beads::{adapter, BdError, BdResult, Issue, IssueType};

const HOUR_MS: i64 = 3_600_000;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct InsightsRequest {
    /// Ids from `bd ready`, in its order.
    pub ready_ids: Vec<String>,
    /// The evaluation time, ms since the Unix epoch.
    pub now_ms: f64,
    /// Most ready issues listed per assignee as "next".
    pub next_limit: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum AttentionKind {
    /// An agent labelled the issue `human`: it waits for a person's
    /// answer (`bd human`).
    Human,
    Overdue,
    Blocked,
    Orphaned,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AttentionIssue {
    pub id: String,
    pub kind: AttentionKind,
    /// Whole hours since the last write (overdue: since `due_at`).
    pub hours: u32,
    /// Whole days since the last write (overdue: since `due_at`).
    pub days: u32,
}

/// The bd 1.4 claim lease of a piece of work in progress.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum LeaseState {
    /// No lease on this machine: the hour threshold decides.
    None,
    /// The holder keeps heartbeating.
    Live,
    /// The lease ran out: `bd reclaim` can take the work back.
    Expired,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AgentWorkRef {
    pub id: String,
    pub hours: u32,
    pub orphaned: bool,
    pub lease: LeaseState,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AgentRow {
    /// Assignee name; '' collects in-progress work nobody holds.
    pub assignee: String,
    pub in_progress: Vec<AgentWorkRef>,
    /// The newest write among the in-progress issues, ms since epoch.
    pub last_change_ms: Option<f64>,
    pub orphaned_count: u32,
    /// Ready issues assigned to this assignee, not started yet.
    pub next: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ParallelGroupRef {
    /// Epic id; '' for issues without a parent.
    pub epic: String,
    /// Epic title when the epic is in the dataset.
    pub title: Option<String>,
    pub ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AgentInsights {
    /// Watcher revision the evaluation used; `None` after a cold read.
    pub revision: Option<u32>,
    /// Overdue issues (longest overdue first), then long-blocked
    /// issues (oldest first), then orphaned claims (oldest first);
    /// ties by id.
    pub attention: Vec<AttentionIssue>,
    pub agents: Vec<AgentRow>,
    pub parallel: Vec<ParallelGroupRef>,
}

fn touched_at(issue: &Issue) -> DateTime<Utc> {
    let written = issue.updated_at.unwrap_or(issue.created_at);
    issue.heartbeat_at.map_or(written, |beat| beat.max(written))
}

fn lease_state(issue: &Issue, now_ms: i64) -> LeaseState {
    match issue.lease_expires_at {
        None => LeaseState::None,
        Some(at) if at.timestamp_millis() <= now_ms => LeaseState::Expired,
        Some(_) => LeaseState::Live,
    }
}

fn hours_since(at: DateTime<Utc>, now_ms: i64) -> u32 {
    let elapsed = now_ms.saturating_sub(at.timestamp_millis()).max(0);
    u32::try_from(elapsed / HOUR_MS).unwrap_or(u32::MAX)
}

fn assignee_of(issue: &Issue) -> String {
    issue
        .assignee
        .as_deref()
        .map(str::trim)
        .unwrap_or("")
        .to_owned()
}

fn is_work(issue: &Issue) -> bool {
    !matches!(issue.issue_type, IssueType::Epic | IssueType::Gate) && !is_merge_slot(issue)
}

/// `bd human list`: not closed and labelled `human`.
pub fn needs_human(issue: &Issue) -> bool {
    !crate::beads::issue_status_is_closed(&issue.status)
        && issue.labels.iter().any(|l| l.name == "human")
}

/// The slot issue of `bd merge-slot` (label `gt:slot`): coordination
/// state, not work. Its holder shows on the merge slot card instead.
pub fn is_merge_slot(issue: &Issue) -> bool {
    issue.labels.iter().any(|l| l.name == "gt:slot")
}

fn priority(issue: &Issue) -> u8 {
    issue.priority as u8
}

/// The evaluation; pure and deterministic for the same input.
pub fn evaluate(
    issues: &[Arc<Issue>],
    req: &InsightsRequest,
    rules: &crate::beads::rules::RuleSettings,
    revision: Option<u32>,
) -> AgentInsights {
    // f64 ms → i64; NaN or out of range counts as the epoch.
    let now_ms = if req.now_ms.is_finite() {
        req.now_ms as i64
    } else {
        0
    };
    let by_id: HashMap<&str, &Issue> = issues.iter().map(|i| (i.id.as_str(), &**i)).collect();

    let mut attention_orphaned = Vec::new();
    let mut attention_blocked = Vec::new();
    let mut attention_overdue = Vec::new();
    let mut attention_human = Vec::new();
    let mut agents: BTreeMap<String, AgentRow> = BTreeMap::new();
    let agent_for = |agents: &mut BTreeMap<String, AgentRow>, name: String| {
        agents
            .entry(name.clone())
            .or_insert_with(|| AgentRow {
                assignee: name,
                in_progress: Vec::new(),
                last_change_ms: None,
                orphaned_count: 0,
                next: Vec::new(),
            })
            .assignee
            .clone()
    };

    for issue in issues.iter().filter(|i| !is_merge_slot(i)) {
        if needs_human(issue) {
            let hours = hours_since(issue.created_at, now_ms);
            attention_human.push(AttentionIssue {
                id: issue.id.clone(),
                kind: AttentionKind::Human,
                hours,
                days: hours / 24,
            });
        }
        if let Some(due) = issue.due_at {
            let closed = crate::beads::issue_status_is_closed(&issue.status);
            let state = crate::beads::rules::due_state(due, closed, now_ms, rules.due_soon_hours);
            if state == crate::beads::rules::DueState::Overdue {
                let hours = hours_since(due, now_ms);
                attention_overdue.push(AttentionIssue {
                    id: issue.id.clone(),
                    kind: AttentionKind::Overdue,
                    hours,
                    days: hours / 24,
                });
            }
        }
        let at = touched_at(issue);
        let hours = hours_since(at, now_ms);
        let days = hours / 24;
        match issue.status.as_str() {
            "in_progress" => {
                let lease = lease_state(issue, now_ms);
                let orphaned = match lease {
                    LeaseState::Expired => true,
                    LeaseState::Live => false,
                    LeaseState::None => hours >= rules.orphan_hours,
                    // Waiting for a person is not abandoned work.
                } && !needs_human(issue);
                if orphaned {
                    attention_orphaned.push(AttentionIssue {
                        id: issue.id.clone(),
                        kind: AttentionKind::Orphaned,
                        hours,
                        days,
                    });
                }
                let key = agent_for(&mut agents, assignee_of(issue));
                let agent = agents.get_mut(&key).expect("just inserted");
                agent.in_progress.push(AgentWorkRef {
                    id: issue.id.clone(),
                    hours,
                    orphaned,
                    lease,
                });
                if orphaned {
                    agent.orphaned_count += 1;
                }
                let ms = at.timestamp_millis() as f64;
                if agent.last_change_ms.is_none_or(|last| ms > last) {
                    agent.last_change_ms = Some(ms);
                }
            }
            "blocked" if days >= rules.stale_blocked_days => {
                attention_blocked.push(AttentionIssue {
                    id: issue.id.clone(),
                    kind: AttentionKind::Blocked,
                    hours,
                    days,
                });
            }
            _ => {}
        }
    }

    // Ready work: assigned → "next", else grouped by epic.
    let mut ready: Vec<&Issue> = req
        .ready_ids
        .iter()
        .filter_map(|id| by_id.get(id.as_str()).copied())
        .filter(|i| i.status == "open" && is_work(i))
        .collect();
    ready.sort_by(|a, b| priority(a).cmp(&priority(b)).then_with(|| a.id.cmp(&b.id)));
    let mut groups: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for issue in ready {
        let assignee = assignee_of(issue);
        if assignee.is_empty() {
            groups
                .entry(issue.parent.clone().unwrap_or_default())
                .or_default()
                .push(issue.id.clone());
            continue;
        }
        let key = agent_for(&mut agents, assignee);
        let agent = agents.get_mut(&key).expect("just inserted");
        if agent.next.len() < req.next_limit as usize {
            agent.next.push(issue.id.clone());
        }
    }

    let mut agents: Vec<AgentRow> = agents.into_values().collect();
    for agent in &mut agents {
        agent.in_progress.sort_by(|a, b| {
            b.orphaned
                .cmp(&a.orphaned)
                .then(b.hours.cmp(&a.hours))
                .then_with(|| a.id.cmp(&b.id))
        });
    }
    agents.sort_by(|a, b| {
        a.assignee
            .is_empty()
            .cmp(&b.assignee.is_empty())
            .then(b.orphaned_count.cmp(&a.orphaned_count))
            .then(b.in_progress.len().cmp(&a.in_progress.len()))
            .then_with(|| a.assignee.cmp(&b.assignee))
    });

    let mut parallel: Vec<ParallelGroupRef> = groups
        .into_iter()
        .map(|(epic, ids)| ParallelGroupRef {
            title: by_id.get(epic.as_str()).map(|e| e.title.clone()),
            epic,
            ids,
        })
        .collect();
    parallel.sort_by(|a, b| {
        a.epic
            .is_empty()
            .cmp(&b.epic.is_empty())
            .then(b.ids.len().cmp(&a.ids.len()))
            .then_with(|| a.epic.cmp(&b.epic))
    });

    let oldest_first = |list: &mut Vec<AttentionIssue>| {
        list.sort_by(|a, b| b.hours.cmp(&a.hours).then_with(|| a.id.cmp(&b.id)));
    };
    oldest_first(&mut attention_orphaned);
    oldest_first(&mut attention_blocked);
    oldest_first(&mut attention_overdue);
    oldest_first(&mut attention_human);
    let mut attention = attention_human;
    attention.append(&mut attention_overdue);
    attention.append(&mut attention_blocked);
    attention.append(&mut attention_orphaned);

    AgentInsights {
        revision,
        attention,
        agents,
        parallel,
    }
}

/// Tauri command: the agent and attention evaluation of `cwd`, on the
/// active watcher's snapshot (no bd call), else on one full read.
#[tauri::command]
pub async fn bd_agent_insights(
    state: tauri::State<'_, crate::beads::watcher::WatcherState>,
    cwd: String,
    request: InsightsRequest,
) -> BdResult<AgentInsights> {
    let rules = crate::beads::rules::current();
    if let Some(view) = state.view_or_next_read(&cwd).await {
        let revision = view.revision;
        // The evaluation runs on the shared snapshot, off the async
        // runtime's worker and outside every lock.
        return tauri::async_runtime::spawn_blocking(move || {
            evaluate(view.rows(), &request, &rules, Some(revision))
        })
        .await
        .map_err(|e| BdError::IoError {
            message: format!("insights task failed: {e}"),
        });
    }
    let issues = read_issues(Path::new(&cwd)).await?;
    Ok(evaluate(&issues, &request, &rules, None))
}

/// One full read, for evaluations without a watcher view.
pub(crate) async fn read_issues(path: &Path) -> BdResult<Vec<Arc<Issue>>> {
    Ok(adapter::source_for(path)
        .all(path, adapter::Lane::Interactive)
        .await?
        .into_iter()
        .map(Arc::new)
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn now() -> DateTime<Utc> {
        Utc.with_ymd_and_hms(2026, 12, 16, 12, 0, 0).unwrap()
    }

    fn hours_ago(n: i64) -> DateTime<Utc> {
        now() - chrono::Duration::hours(n)
    }

    fn issue(id: &str, status: &str) -> Issue {
        let mut i = Issue::test_default(id, "t", status.to_string());
        i.created_at = hours_ago(500);
        i.updated_at = None;
        i
    }

    fn with(mut i: Issue, f: impl FnOnce(&mut Issue)) -> Arc<Issue> {
        f(&mut i);
        Arc::new(i)
    }

    fn rules(orphan_hours: u32) -> crate::beads::rules::RuleSettings {
        crate::beads::rules::RuleSettings {
            orphan_hours,
            ..crate::beads::rules::RuleSettings::default()
        }
    }

    fn req(ready: &[&str]) -> InsightsRequest {
        InsightsRequest {
            ready_ids: ready.iter().map(|s| (*s).to_owned()).collect(),
            now_ms: now().timestamp_millis() as f64,
            next_limit: 3,
        }
    }

    fn working(id: &str, assignee: Option<&str>, hours: i64) -> Arc<Issue> {
        with(issue(id, "in_progress"), |i| {
            i.assignee = assignee.map(str::to_owned);
            i.updated_at = Some(hours_ago(hours));
        })
    }

    #[test]
    fn open_issues_labelled_human_come_first_oldest_first() {
        let human = |id: &str, status: &str, age: i64| {
            with(issue(id, status), |i| {
                i.labels = vec![crate::beads::Label {
                    name: "human".into(),
                    color: None,
                }];
                i.created_at = hours_ago(age);
            })
        };
        let issues = vec![
            with(issue("late", "open"), |i| i.due_at = Some(hours_ago(48))),
            human("young", "open", 2),
            human("old", "in_progress", 30),
            human("done", "closed", 90),
        ];
        let out = evaluate(&issues, &req(&[]), &rules(24), None);
        let ids: Vec<_> = out
            .attention
            .iter()
            .map(|a| (a.id.as_str(), a.kind))
            .collect();
        assert_eq!(
            ids,
            vec![
                ("old", AttentionKind::Human),
                ("young", AttentionKind::Human),
                ("late", AttentionKind::Overdue),
            ]
        );
    }

    #[test]
    fn the_merge_slot_issue_is_neither_work_nor_orphaned() {
        let slot = |status: &str| {
            with(issue("ws-merge-slot", status), |i| {
                i.labels = vec![crate::beads::Label {
                    name: "gt:slot".into(),
                    color: None,
                }];
                i.updated_at = Some(hours_ago(99));
            })
        };
        let out = evaluate(&[slot("in_progress")], &req(&[]), &rules(24), None);
        assert!(out.agents.is_empty() && out.attention.is_empty());
        let out = evaluate(&[slot("open")], &req(&["ws-merge-slot"]), &rules(24), None);
        assert!(out.parallel.is_empty());
    }

    #[test]
    fn orphaned_only_when_in_progress_at_or_past_the_threshold() {
        let issues = vec![
            working("at", None, 24),
            working("below", None, 23),
            with(issue("open-old", "open"), |i| {
                i.updated_at = Some(hours_ago(99))
            }),
        ];
        let out = evaluate(&issues, &req(&[]), &rules(24), None);
        let orphaned: Vec<_> = out.attention.iter().map(|a| a.id.as_str()).collect();
        assert_eq!(orphaned, vec!["at"]);
        // Changing the setting changes the answer.
        let out = evaluate(&issues, &req(&[]), &rules(4), None);
        assert_eq!(out.attention.len(), 2);
    }

    #[test]
    fn falls_back_to_creation_and_treats_the_future_as_now() {
        let issues = vec![
            with(issue("created", "in_progress"), |_| {}),
            with(issue("future", "in_progress"), |i| {
                i.updated_at = Some(now() + chrono::Duration::hours(5));
            }),
        ];
        let out = evaluate(&issues, &req(&[]), &rules(24), None);
        let work = &out.agents[0].in_progress;
        assert_eq!(work[0].id, "created");
        assert_eq!(work[0].hours, 500);
        assert_eq!(work[1].hours, 0);
    }

    #[test]
    fn a_lease_decides_over_the_hour_threshold() {
        let lease = |id: &str, expires_in: i64, hours: i64| {
            with(issue(id, "in_progress"), |i| {
                i.updated_at = Some(hours_ago(hours));
                i.lease_expires_at = Some(now() + chrono::Duration::minutes(expires_in));
                i.heartbeat_at = Some(hours_ago(hours));
            })
        };
        let issues = vec![
            // Live lease, old write: not orphaned.
            lease("live", 4, 99),
            // Expired lease, fresh write: orphaned.
            lease("expired", -1, 0),
            working("plain", None, 30),
        ];
        let out = evaluate(&issues, &req(&[]), &rules(24), None);
        let work: Vec<_> = out.agents[0]
            .in_progress
            .iter()
            .map(|w| (w.id.as_str(), w.orphaned, w.lease))
            .collect();
        assert_eq!(
            work,
            vec![
                ("plain", true, LeaseState::None),
                ("expired", true, LeaseState::Expired),
                ("live", false, LeaseState::Live),
            ]
        );
    }

    #[test]
    fn a_heartbeat_counts_as_a_touch() {
        let issues = vec![with(issue("beat", "in_progress"), |i| {
            i.updated_at = Some(hours_ago(40));
            i.heartbeat_at = Some(hours_ago(2));
        })];
        let out = evaluate(&issues, &req(&[]), &rules(24), None);
        assert_eq!(out.agents[0].in_progress[0].hours, 2);
        assert!(!out.agents[0].in_progress[0].orphaned);
    }

    #[test]
    fn overdue_issues_come_first_and_closed_or_future_ones_do_not() {
        let due = |id: &str, status: &str, hours: i64| {
            with(issue(id, status), |i| i.due_at = Some(hours_ago(hours)))
        };
        let issues = vec![
            due("late-2d", "open", 48),
            due("late-1h", "in_progress", 1),
            due("closed", "closed", 99),
            due("future", "open", -5),
            with(issue("b", "blocked"), |i| {
                i.updated_at = Some(hours_ago(10 * 24))
            }),
        ];
        let out = evaluate(&issues, &req(&[]), &rules(1000), None);
        let ids: Vec<_> = out
            .attention
            .iter()
            .map(|a| (a.id.as_str(), a.kind, a.days))
            .collect();
        assert_eq!(
            ids,
            vec![
                ("late-2d", AttentionKind::Overdue, 2),
                ("late-1h", AttentionKind::Overdue, 0),
                ("b", AttentionKind::Blocked, 10),
            ]
        );
    }

    #[test]
    fn blocked_for_exactly_the_threshold_needs_attention() {
        let issues = vec![
            with(issue("b-7", "blocked"), |i| {
                i.updated_at = Some(hours_ago(7 * 24))
            }),
            with(issue("b-6", "blocked"), |i| {
                i.updated_at = Some(hours_ago(7 * 24 - 1))
            }),
            with(issue("b-30", "blocked"), |i| {
                i.updated_at = Some(hours_ago(30 * 24))
            }),
        ];
        let out = evaluate(&issues, &req(&[]), &rules(24), None);
        let got: Vec<_> = out
            .attention
            .iter()
            .map(|a| (a.id.as_str(), a.days))
            .collect();
        assert_eq!(got, vec![("b-30", 30), ("b-7", 7)]);
    }

    #[test]
    fn summarises_work_per_assignee_orphaned_first() {
        let issues = vec![
            working("a-1", Some("alice"), 2),
            working("b-1", Some("bot"), 1),
            working("b-2", Some("bot"), 30),
            working("u-1", None, 3),
            with(issue("done", "closed"), |i| {
                i.assignee = Some("carol".into())
            }),
        ];
        let out = evaluate(&issues, &req(&[]), &rules(24), Some(7));
        assert_eq!(out.revision, Some(7));
        let names: Vec<_> = out.agents.iter().map(|a| a.assignee.as_str()).collect();
        assert_eq!(names, vec!["bot", "alice", ""]);
        let bot = &out.agents[0];
        assert_eq!(bot.orphaned_count, 1);
        let ids: Vec<_> = bot.in_progress.iter().map(|w| w.id.as_str()).collect();
        assert_eq!(ids, vec!["b-2", "b-1"]);
        assert_eq!(
            bot.last_change_ms,
            Some(hours_ago(1).timestamp_millis() as f64)
        );
    }

    #[test]
    fn an_assignee_alone_is_no_running_agent() {
        let issues = vec![
            with(issue("o-1", "open"), |i| i.assignee = Some("alice".into())),
            with(issue("b-1", "blocked"), |i| i.assignee = Some("bob".into())),
        ];
        let out = evaluate(&issues, &req(&[]), &rules(24), None);
        assert!(out.agents.is_empty());
    }

    #[test]
    fn lists_assigned_ready_work_as_next_and_the_rest_by_epic() {
        let p = |id: &str, f: &dyn Fn(&mut Issue)| with(issue(id, "open"), |i| f(i));
        let issues = vec![
            p("e-1", &|i| {
                i.title = "Epic one".into();
                i.issue_type = IssueType::Epic;
            }),
            p("n-2", &|i| {
                i.assignee = Some("alice".into());
                i.priority = crate::beads::IssuePriority::P3;
            }),
            p("n-1", &|i| {
                i.assignee = Some("alice".into());
                i.priority = crate::beads::IssuePriority::P1;
            }),
            p("n-3", &|i| i.assignee = Some("alice".into())),
            p("n-4", &|i| i.assignee = Some("alice".into())),
            p("p-1", &|i| i.parent = Some("e-1".into())),
            p("p-2", &|i| {
                i.parent = Some("e-1".into());
                i.priority = crate::beads::IssuePriority::P0;
            }),
            p("p-3", &|i| i.parent = Some("e-9".into())),
            p("p-4", &|_| {}),
            p("skip-epic", &|i| i.issue_type = IssueType::Epic),
            with(issue("skip-busy", "in_progress"), |_| {}),
        ];
        let ready = [
            "n-2",
            "n-1",
            "n-3",
            "n-4",
            "p-1",
            "p-2",
            "p-3",
            "p-4",
            "skip-epic",
            "skip-busy",
            "missing",
        ];
        let out = evaluate(&issues, &req(&ready), &rules(24), None);
        let alice = out.agents.iter().find(|a| a.assignee == "alice").unwrap();
        assert_eq!(alice.next, vec!["n-1", "n-3", "n-4"]);
        assert!(alice.in_progress.is_empty());
        let groups: Vec<_> = out
            .parallel
            .iter()
            .map(|g| (g.epic.as_str(), g.title.as_deref(), g.ids.clone()))
            .collect();
        assert_eq!(
            groups,
            vec![
                (
                    "e-1",
                    Some("Epic one"),
                    vec!["p-2".to_owned(), "p-1".to_owned()]
                ),
                ("e-9", None, vec!["p-3".to_owned()]),
                ("", None, vec!["p-4".to_owned()]),
            ]
        );
    }

    #[test]
    fn stable_order_for_equal_groups_and_trimmed_names() {
        let issues = vec![
            working("x-2", Some("x"), 3),
            working("x-1", Some("x"), 3),
            working("y-1", Some(" y "), 3),
            with(issue("r-2", "open"), |i| i.parent = Some("e-b".into())),
            with(issue("r-1", "open"), |i| i.parent = Some("e-a".into())),
        ];
        let out = evaluate(&issues, &req(&["r-2", "r-1"]), &rules(24), None);
        let names: Vec<_> = out.agents.iter().map(|a| a.assignee.as_str()).collect();
        assert_eq!(names, vec!["x", "y"]);
        let ids: Vec<_> = out.agents[0]
            .in_progress
            .iter()
            .map(|w| w.id.as_str())
            .collect();
        assert_eq!(ids, vec!["x-1", "x-2"]);
        let epics: Vec<_> = out.parallel.iter().map(|g| g.epic.as_str()).collect();
        assert_eq!(epics, vec!["e-a", "e-b"]);
    }

    #[test]
    fn is_empty_without_work() {
        let out = evaluate(&[], &req(&[]), &rules(24), None);
        assert!(out.agents.is_empty() && out.parallel.is_empty() && out.attention.is_empty());
    }
}
