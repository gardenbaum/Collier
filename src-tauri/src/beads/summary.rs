//! Compact per-workspace counts (Collier-Native-01 D01).
//!
//! The workspace rail and «All projects» need status counts, not
//! issues. Over IPC goes only a [`WorkspaceSummary`]: never
//! descriptions or issue arrays.
//!
//! Sources, cheapest first:
//! 1. The active watcher's snapshot (no bd call, see
//!    [`super::watcher::WatcherState::view`]).
//! 2. `bd count --by-status --exclude-type gate --json`, a few bytes.
//!    Gates are excluded because `bd list --all`, the reference for
//!    every list in Collier, hides them too.
//! 3. If bd doesn't understand that (an older CLI), the full list with
//!    a minimal projection: only `status` is deserialised.
//!
//! A workspace that can't be read is an error, never a zero summary.
//! At most [`COLD_SUMMARY_SLOTS`] cold summaries run at once.

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::LazyLock;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use specta::Type;
use tokio::sync::Semaphore;

use crate::beads::envelope::take_data;
use crate::beads::list::FULL_LIST_ARGV;
use crate::beads::{runner, BdError, BdResult};

/// Cold summaries that may run at the same time.
pub const COLD_SUMMARY_SLOTS: usize = 3;

static COLD_SLOTS: LazyLock<Semaphore> = LazyLock::new(|| Semaphore::new(COLD_SUMMARY_SLOTS));

pub const COUNT_ARGV: [&str; 5] = ["count", "--by-status", "--exclude-type", "gate", "--json"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SummarySource {
    /// The active watcher's snapshot.
    Watcher,
    /// `bd count --by-status`.
    Count,
    /// The full list, reduced to statuses (older bd).
    List,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StatusCount {
    pub status: String,
    pub count: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSummary {
    pub open: u32,
    pub in_progress: u32,
    pub blocked: u32,
    pub closed: u32,
    /// Everything not closed (open, in progress, blocked, custom).
    pub active: u32,
    pub total: u32,
    /// Every status with its count, sorted by status name.
    pub by_status: Vec<StatusCount>,
    pub source: SummarySource,
    /// When the counts were taken, ms since the Unix epoch.
    pub taken_at_ms: f64,
}

fn now_ms() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

/// Build a summary from per-status counts.
pub fn from_counts(counts: BTreeMap<String, u32>, source: SummarySource) -> WorkspaceSummary {
    let get = |s: &str| counts.get(s).copied().unwrap_or(0);
    let total: u32 = counts.values().sum();
    let closed = get("closed");
    WorkspaceSummary {
        open: get("open"),
        in_progress: get("in_progress"),
        blocked: get("blocked"),
        closed,
        active: total - closed,
        total,
        by_status: counts
            .into_iter()
            .filter(|(_, count)| *count > 0)
            .map(|(status, count)| StatusCount { status, count })
            .collect(),
        source,
        taken_at_ms: now_ms(),
    }
}

/// Counts over issues the caller holds (tests; the watcher keeps its
/// counts incrementally in `facets::FacetCounts`).
#[cfg(test)]
pub fn from_issues<'a>(
    issues: impl IntoIterator<Item = &'a crate::beads::Issue>,
    source: SummarySource,
) -> WorkspaceSummary {
    let mut counts = BTreeMap::new();
    for issue in issues {
        *counts.entry(issue.status.clone()).or_insert(0) += 1;
    }
    from_counts(counts, source)
}

#[derive(Deserialize)]
struct CountGroup {
    group: String,
    count: u32,
}

#[derive(Deserialize)]
struct CountAnswer {
    #[serde(default)]
    groups: Option<Vec<CountGroup>>,
}

fn data_or_root(value: Value) -> Value {
    match &value {
        Value::Object(map) if map.contains_key("data") => take_data(value).unwrap_or(Value::Null),
        _ => value,
    }
}

/// Parse `bd count --by-status --json` (`{ total, groups: [...] }`,
/// enveloped or not).
pub fn parse_count(value: Value) -> BdResult<BTreeMap<String, u32>> {
    let answer: CountAnswer =
        serde_json::from_value(data_or_root(value)).map_err(|e| BdError::ParseError {
            message: format!("failed to parse bd count: {e}"),
        })?;
    let groups = answer.groups.ok_or_else(|| BdError::ParseError {
        message: "bd count answered without groups".to_string(),
    })?;
    let mut counts = BTreeMap::new();
    for g in groups {
        *counts.entry(g.group).or_insert(0) += g.count;
    }
    Ok(counts)
}

#[derive(Deserialize)]
struct StatusOnly {
    status: String,
}

/// Parse a full `bd list --json` answer, keeping only statuses.
pub fn parse_list_statuses(value: Value) -> BdResult<BTreeMap<String, u32>> {
    let rows: Option<Vec<StatusOnly>> =
        serde_json::from_value(data_or_root(value)).map_err(|e| BdError::ParseError {
            message: format!("failed to parse bd list: {e}"),
        })?;
    let mut counts = BTreeMap::new();
    for row in rows.unwrap_or_default() {
        *counts.entry(row.status).or_insert(0) += 1;
    }
    Ok(counts)
}

/// Whether a failed `bd count` means "this bd can't count like that"
/// (then the list fallback runs) rather than "the source is gone".
fn count_unsupported(err: &BdError) -> bool {
    matches!(
        err,
        BdError::NonZeroExit { .. } | BdError::ParseError { .. }
    )
}

fn json_of(output: runner::BdOutput) -> BdResult<Value> {
    match output {
        runner::BdOutput::Json { value } => Ok(value),
        runner::BdOutput::Text { value } => {
            serde_json::from_str(&value).map_err(|e| BdError::ParseError {
                message: format!("expected JSON from bd: {e}"),
            })
        }
    }
}

/// A summary without a watcher: `bd count`, else the list projection.
pub async fn cold_summary(path: &Path) -> BdResult<WorkspaceSummary> {
    with_slot(&COLD_SLOTS, read_summary(path)).await
}

/// Run `work` in one of `slots` ([`COLD_SUMMARY_SLOTS`] in production).
async fn with_slot<T>(
    slots: &Semaphore,
    work: impl std::future::Future<Output = BdResult<T>>,
) -> BdResult<T> {
    let _slot = slots.acquire().await.map_err(|e| BdError::IoError {
        message: format!("summary slots closed: {e}"),
    })?;
    work.await
}

async fn read_summary(path: &Path) -> BdResult<WorkspaceSummary> {
    let counted = runner::run_bd(&COUNT_ARGV, path)
        .await
        .and_then(json_of)
        .and_then(parse_count);
    match counted {
        Ok(counts) => Ok(from_counts(counts, SummarySource::Count)),
        Err(e) if count_unsupported(&e) => {
            log::debug!("bd count unusable ({e:?}), counting the list");
            let value = json_of(runner::run_bd(&FULL_LIST_ARGV, path).await?)?;
            Ok(from_counts(
                parse_list_statuses(value)?,
                SummarySource::List,
            ))
        }
        Err(e) => Err(e),
    }
}

/// Tauri command: counts of `cwd`. Read from the active watcher's
/// snapshot when it covers `cwd`, else cold (see the module docs).
#[tauri::command]
pub async fn bd_workspace_summary(
    state: tauri::State<'_, crate::beads::watcher::WatcherState>,
    cwd: String,
) -> BdResult<WorkspaceSummary> {
    if let Some(view) = state.view(&cwd) {
        // Kept incrementally with the snapshot (E05): no scan.
        return Ok(view.facets().summary());
    }
    cold_summary(Path::new(&cwd)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::beads::Issue;
    use serde_json::json;

    fn issue(id: &str, status: &str) -> Issue {
        Issue::test_default(id, id, status.to_string())
    }

    #[test]
    fn counts_custom_closed_and_manually_blocked_statuses() {
        let issues = [
            issue("a", "open"),
            issue("b", "closed"),
            issue("c", "blocked"),
            issue("d", "review"),
            issue("e", "in_progress"),
            issue("f", "open"),
        ];
        let s = from_issues(issues.iter(), SummarySource::Watcher);
        assert_eq!(
            (
                s.open,
                s.in_progress,
                s.blocked,
                s.closed,
                s.active,
                s.total
            ),
            (2, 1, 1, 1, 5, 6)
        );
        assert_eq!(
            s.by_status,
            vec![
                StatusCount {
                    status: "blocked".into(),
                    count: 1
                },
                StatusCount {
                    status: "closed".into(),
                    count: 1
                },
                StatusCount {
                    status: "in_progress".into(),
                    count: 1
                },
                StatusCount {
                    status: "open".into(),
                    count: 2
                },
                StatusCount {
                    status: "review".into(),
                    count: 1
                },
            ]
        );
    }

    #[test]
    fn an_empty_workspace_is_all_zero() {
        let s = from_issues(std::iter::empty(), SummarySource::Count);
        assert_eq!((s.total, s.active), (0, 0));
        assert!(s.by_status.is_empty());
        assert_eq!(
            parse_count(json!({"data": {"total": 0, "groups": []}}))
                .unwrap()
                .len(),
            0
        );
        assert_eq!(parse_list_statuses(json!({"data": null})).unwrap().len(), 0);
    }

    #[test]
    fn count_and_list_fallback_agree() {
        let count = json!({"schema_version": 1, "data": {"total": 4, "groups": [
            {"group": "blocked", "count": 1},
            {"group": "closed", "count": 1},
            {"group": "review", "count": 2},
        ]}});
        let list = json!({"data": [
            {"id": "a", "status": "review", "description": "long text"},
            {"id": "b", "status": "closed"},
            {"id": "c", "status": "blocked"},
            {"id": "d", "status": "review"},
        ]});
        assert_eq!(
            parse_count(count).unwrap(),
            parse_list_statuses(list).unwrap()
        );
        // Without an envelope too.
        assert_eq!(
            parse_count(json!({"total": 1, "groups": [{"group": "open", "count": 1}]}))
                .unwrap()
                .get("open"),
            Some(&1)
        );
    }

    #[test]
    fn a_count_without_groups_is_a_parse_error() {
        let err = parse_count(json!({"data": {"count": 3}})).unwrap_err();
        assert!(count_unsupported(&err));
    }

    #[test]
    fn unreachable_sources_are_not_retried_as_a_list() {
        assert!(!count_unsupported(&BdError::Timeout { seconds: 30 }));
        assert!(!count_unsupported(&BdError::NotARepo { path: "/x".into() }));
        assert!(count_unsupported(&BdError::NonZeroExit {
            code: 1,
            stdout: String::new(),
            stderr: "unknown flag: --exclude-type".into()
        }));
    }

    #[tokio::test]
    async fn at_most_three_cold_summaries_run_at_once() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;
        // Own slots: other tests use the shared ones in parallel.
        let slots = Arc::new(Semaphore::new(COLD_SUMMARY_SLOTS));
        let running = Arc::new(AtomicUsize::new(0));
        let peak = Arc::new(AtomicUsize::new(0));
        let tasks: Vec<_> = (0..10)
            .map(|_| {
                let (running, peak, slots) = (running.clone(), peak.clone(), slots.clone());
                tokio::spawn(async move {
                    with_slot(&slots, async move {
                        let now = running.fetch_add(1, Ordering::SeqCst) + 1;
                        peak.fetch_max(now, Ordering::SeqCst);
                        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
                        running.fetch_sub(1, Ordering::SeqCst);
                        Ok::<_, BdError>(())
                    })
                    .await
                })
            })
            .collect();
        for t in tasks {
            t.await.unwrap().unwrap();
        }
        assert_eq!(peak.load(Ordering::SeqCst), COLD_SUMMARY_SLOTS);
    }

    #[tokio::test]
    async fn a_missing_workspace_is_an_error_not_zero() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("gone");
        let got = cold_summary(&missing).await;
        assert!(got.is_err(), "{got:?}");
    }
}
