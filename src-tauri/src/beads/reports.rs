//! Reports (wave «Collier verbindet», package 4): throughput per
//! week, lead time, open work by priority and age, and epic progress,
//! computed from one snapshot of the workspace. Runs on the watcher's
//! snapshot when there is one (no bd call), else on one full read,
//! like the agent insights.
//!
//! Weeks start on Monday, in UTC: a report is a trend, and a closing
//! at 00:30 local time landing in the previous week does not change
//! it. The CSV export writes the same numbers to a file the reader
//! chose in the save dialog.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use chrono::{DateTime, Datelike, Duration, NaiveDate, TimeZone, Utc};
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::beads::{insights, BdError, BdResult, Issue, IssueType};

#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ReportRequest {
    /// The evaluation time, ms since the Unix epoch.
    pub now_ms: f64,
    /// Weeks shown, the current one included (1–52).
    pub weeks: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WeekCount {
    /// Monday of the week, `YYYY-MM-DD`.
    pub start: String,
    pub created: u32,
    pub done: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LeadTime {
    /// Issues closed in the window.
    pub count: u32,
    /// Days from creation to closing.
    pub median_days: Option<f64>,
    pub p85_days: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PriorityAge {
    /// 0–4.
    pub priority: u8,
    /// Open issues by age: under 7 days, 7–30, 30–90, older.
    pub buckets: [u32; 4],
}

#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EpicProgress {
    pub id: String,
    pub title: String,
    pub closed: u32,
    pub total: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    /// Oldest week first.
    pub weeks: Vec<WeekCount>,
    pub lead_time: LeadTime,
    /// P0 first; every priority is listed.
    pub open_by_priority: Vec<PriorityAge>,
    /// Open epics with children, furthest along first.
    pub epics: Vec<EpicProgress>,
    pub open: u32,
}

fn is_closed(issue: &Issue) -> bool {
    issue.status == "closed" || issue.status == "tombstone"
}

fn monday(at: DateTime<Utc>) -> NaiveDate {
    let day = at.date_naive();
    day - Duration::days(i64::from(day.weekday().num_days_from_monday()))
}

fn percentile(sorted: &[f64], p: f64) -> Option<f64> {
    if sorted.is_empty() {
        return None;
    }
    // Nearest rank: the smallest value with at least p of the data
    // at or below it.
    let rank = (p * sorted.len() as f64).ceil().max(1.0) as usize;
    sorted.get(rank - 1).map(|v| (v * 10.0).round() / 10.0)
}

pub fn evaluate(issues: &[Arc<Issue>], request: &ReportRequest) -> Report {
    let now = Utc
        .timestamp_millis_opt(request.now_ms as i64)
        .single()
        .unwrap_or_else(Utc::now);
    let weeks = request.weeks.clamp(1, 52);
    let this_week = monday(now);
    let first = this_week - Duration::weeks(i64::from(weeks - 1));
    let mut counts: Vec<WeekCount> = (0..weeks)
        .map(|i| WeekCount {
            start: (first + Duration::weeks(i64::from(i))).to_string(),
            created: 0,
            done: 0,
        })
        .collect();
    let slot = |at: DateTime<Utc>| -> Option<usize> {
        let week = monday(at);
        if week < first || week > this_week {
            return None;
        }
        usize::try_from((week - first).num_weeks()).ok()
    };

    let mut lead_days = Vec::new();
    let mut open = 0;
    let mut by_priority = [[0u32; 4]; 5];
    for issue in issues {
        if let Some(i) = slot(issue.created_at) {
            counts[i].created += 1;
        }
        if is_closed(issue) {
            if let Some(closed) = issue.closed_at {
                if let Some(i) = slot(closed) {
                    counts[i].done += 1;
                    let days = (closed - issue.created_at).num_minutes() as f64 / 1440.0;
                    lead_days.push(days.max(0.0));
                }
            }
            continue;
        }
        open += 1;
        let age = (now - issue.created_at).num_days();
        let bucket = match age {
            ..=6 => 0,
            7..=29 => 1,
            30..=89 => 2,
            _ => 3,
        };
        by_priority[issue.priority as usize][bucket] += 1;
    }
    lead_days.sort_by(f64::total_cmp);

    let mut children: HashMap<&str, (u32, u32)> = HashMap::new();
    for issue in issues {
        if let Some(parent) = issue.parent.as_deref() {
            let entry = children.entry(parent).or_default();
            entry.1 += 1;
            if is_closed(issue) {
                entry.0 += 1;
            }
        }
    }
    let mut epics: Vec<EpicProgress> = issues
        .iter()
        .filter(|i| i.issue_type == IssueType::Epic && !is_closed(i))
        .filter_map(|epic| {
            let (closed, total) = *children.get(epic.id.as_str())?;
            Some(EpicProgress {
                id: epic.id.clone(),
                title: epic.title.clone(),
                closed,
                total,
            })
        })
        .collect();
    epics.sort_by(|a, b| {
        let share = |e: &EpicProgress| f64::from(e.closed) / f64::from(e.total);
        share(b).total_cmp(&share(a)).then_with(|| a.id.cmp(&b.id))
    });

    Report {
        weeks: counts,
        lead_time: LeadTime {
            count: lead_days.len() as u32,
            median_days: percentile(&lead_days, 0.5),
            p85_days: percentile(&lead_days, 0.85),
        },
        open_by_priority: by_priority
            .iter()
            .enumerate()
            .map(|(p, buckets)| PriorityAge {
                priority: p as u8,
                buckets: *buckets,
            })
            .collect(),
        epics,
        open,
    }
}

/// One CSV cell. Text starting like a formula (`=`, `+`, `-`, `@`,
/// tab, CR) gets a leading `'`, so a spreadsheet shows a title such as
/// `=1+1` as text instead of running it.
fn csv_field(value: &str) -> String {
    let value = if value.starts_with(['=', '+', '-', '@', '\t', '\r']) {
        format!("'{value}")
    } else {
        value.to_owned()
    };
    if value.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value
    }
}

/// The report as CSV: one table per section, separated by a blank
/// line, each with its own header row.
pub fn to_csv(report: &Report) -> String {
    let mut out = String::from("week,created,done\n");
    for w in &report.weeks {
        out.push_str(&format!("{},{},{}\n", w.start, w.created, w.done));
    }
    out.push_str("\nlead_time,closed,median_days,p85_days\n");
    let days = |d: Option<f64>| d.map(|d| d.to_string()).unwrap_or_default();
    out.push_str(&format!(
        "window,{},{},{}\n",
        report.lead_time.count,
        days(report.lead_time.median_days),
        days(report.lead_time.p85_days)
    ));
    out.push_str("\npriority,under_7_days,7_to_30_days,30_to_90_days,older\n");
    for p in &report.open_by_priority {
        let [a, b, c, d] = p.buckets;
        out.push_str(&format!("P{},{a},{b},{c},{d}\n", p.priority));
    }
    out.push_str("\nepic,title,closed,total\n");
    for e in &report.epics {
        out.push_str(&format!(
            "{},{},{},{}\n",
            csv_field(&e.id),
            csv_field(&e.title),
            e.closed,
            e.total
        ));
    }
    out
}

async fn snapshot(
    state: &crate::beads::watcher::WatcherState,
    cwd: &str,
) -> BdResult<Vec<Arc<Issue>>> {
    if let Some(view) = state.view_or_next_read(cwd).await {
        return Ok(view.rows().to_vec());
    }
    insights::read_issues(Path::new(cwd)).await
}

/// Tauri command: the report of `cwd`.
#[tauri::command]
pub async fn bd_report(
    state: tauri::State<'_, crate::beads::watcher::WatcherState>,
    cwd: String,
    request: ReportRequest,
) -> BdResult<Report> {
    let issues = snapshot(&state, &cwd).await?;
    Ok(evaluate(&issues, &request))
}

/// Tauri command: write the report of `cwd` as CSV to `file` (a path
/// from the save dialog).
#[tauri::command]
pub async fn bd_report_csv(
    state: tauri::State<'_, crate::beads::watcher::WatcherState>,
    cwd: String,
    request: ReportRequest,
    file: String,
) -> BdResult<()> {
    let file = PathBuf::from(file);
    if !file.is_absolute() {
        return Err(BdError::InvalidInput {
            message: format!("not an absolute path: {}", file.display()),
        });
    }
    let issues = snapshot(&state, &cwd).await?;
    let csv = to_csv(&evaluate(&issues, &request));
    tokio::fs::write(&file, csv)
        .await
        .map_err(|e| BdError::IoError {
            message: format!("{}: {e}", file.display()),
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(y: i32, m: u32, d: u32) -> DateTime<Utc> {
        Utc.with_ymd_and_hms(y, m, d, 12, 0, 0).unwrap()
    }

    fn issue(id: &str, created: DateTime<Utc>, closed: Option<DateTime<Utc>>) -> Issue {
        let mut i = Issue::test_default(
            id,
            id,
            if closed.is_some() { "closed" } else { "open" }.into(),
        );
        i.created_at = created;
        i.closed_at = closed;
        i
    }

    fn request() -> ReportRequest {
        // Thursday 2026-12-24.
        ReportRequest {
            now_ms: at(2026, 12, 24).timestamp_millis() as f64,
            weeks: 3,
        }
    }

    #[test]
    fn counts_weeks_lead_time_and_ages() {
        let mut p0 = issue("a", at(2026, 12, 22), None);
        p0.priority = crate::beads::IssuePriority::P0;
        let issues: Vec<Arc<Issue>> = vec![
            p0,
            issue("b", at(2026, 12, 1), Some(at(2026, 12, 15))),
            issue("c", at(2026, 12, 14), Some(at(2026, 12, 16))),
            issue("d", at(2026, 12, 10), Some(at(2026, 12, 23))),
            issue("e", at(2026, 6, 1), None),
            issue("f", at(2026, 1, 1), Some(at(2026, 2, 1))),
        ]
        .into_iter()
        .map(Arc::new)
        .collect();
        let report = evaluate(&issues, &request());
        let weeks: Vec<(&str, u32, u32)> = report
            .weeks
            .iter()
            .map(|w| (w.start.as_str(), w.created, w.done))
            .collect();
        assert_eq!(
            weeks,
            vec![
                ("2026-12-07", 1, 0),
                ("2026-12-14", 1, 2),
                ("2026-12-21", 1, 1)
            ]
        );
        assert_eq!(report.lead_time.count, 3);
        assert_eq!(report.lead_time.median_days, Some(13.0));
        assert_eq!(report.lead_time.p85_days, Some(14.0));
        assert_eq!(report.open, 2);
        assert_eq!(report.open_by_priority[0].buckets, [1, 0, 0, 0]);
        assert_eq!(report.open_by_priority[2].buckets, [0, 0, 0, 1]);
        assert_eq!(report.open_by_priority.len(), 5);
    }

    #[test]
    fn epics_sort_by_progress_and_skip_closed_or_childless() {
        let epic = |id: &str, closed: bool| {
            let mut e = issue(id, at(2026, 12, 1), closed.then(|| at(2026, 12, 2)));
            e.issue_type = IssueType::Epic;
            e
        };
        let child = |id: &str, parent: &str, closed: bool| {
            let mut c = issue(id, at(2026, 12, 1), closed.then(|| at(2026, 12, 3)));
            c.parent = Some(parent.into());
            c
        };
        let issues: Vec<Arc<Issue>> = vec![
            epic("e1", false),
            epic("e2", false),
            epic("e3", true),
            epic("e4", false),
            child("c1", "e1", true),
            child("c2", "e1", false),
            child("c3", "e2", true),
            child("c4", "e3", false),
        ]
        .into_iter()
        .map(Arc::new)
        .collect();
        let report = evaluate(&issues, &request());
        let epics: Vec<(&str, u32, u32)> = report
            .epics
            .iter()
            .map(|e| (e.id.as_str(), e.closed, e.total))
            .collect();
        assert_eq!(epics, vec![("e2", 1, 1), ("e1", 1, 2)]);
    }

    #[test]
    fn empty_workspace_and_csv() {
        let report = evaluate(
            &[],
            &ReportRequest {
                now_ms: 0.0,
                weeks: 0,
            },
        );
        assert_eq!(report.weeks.len(), 1);
        assert_eq!(report.lead_time.median_days, None);
        let mut with_epic = report.clone();
        with_epic.epics.push(EpicProgress {
            id: "e1".into(),
            title: "Say \"hi\", world".into(),
            closed: 1,
            total: 2,
        });
        let csv = to_csv(&with_epic);
        assert!(csv.starts_with("week,created,done\n1969-12-29,0,0\n"));
        assert!(csv.contains("window,0,,\n"));
        assert!(csv.contains("P4,0,0,0,0\n"));
        assert!(csv.ends_with("e1,\"Say \"\"hi\"\", world\",1,2\n"));
        assert_eq!(csv_field("=1+1"), "'=1+1");
        assert_eq!(csv_field("@SUM(A1)"), "'@SUM(A1)");
        assert_eq!(csv_field("-2,3"), "\"'-2,3\"");
        assert_eq!(csv_field("plain"), "plain");
    }
}
