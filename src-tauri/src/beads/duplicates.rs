//! Similar issues (`bd find-duplicates`, wave «Zeit und Aufräumen»,
//! package 3).
//!
//! bd compares titles and descriptions of open issues token by token
//! (Jaccard similarity, no API key) and answers with candidate pairs.
//! The frontend shows them for review; marking one as a duplicate or
//! as superseded runs through `mutations::bd_mark_duplicate` /
//! `bd_supersede`.

use std::path::Path;

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::beads::{runner, BdResult};

/// bd's default threshold; lower finds more (and weaker) pairs.
pub const DEFAULT_THRESHOLD: f64 = 0.5;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DuplicatePair {
    pub a_id: String,
    pub a_title: String,
    pub b_id: String,
    pub b_title: String,
    /// 0.0..=1.0
    pub similarity: f64,
}

#[derive(Debug, Deserialize)]
struct RawPair {
    issue_a_id: String,
    #[serde(default)]
    issue_a_title: String,
    issue_b_id: String,
    #[serde(default)]
    issue_b_title: String,
    #[serde(default)]
    similarity: f64,
}

#[derive(Debug, Deserialize)]
struct RawResult {
    #[serde(default)]
    pairs: Option<Vec<RawPair>>,
}

fn threshold_arg(threshold: Option<f64>) -> String {
    let t = threshold
        .filter(|t| t.is_finite())
        .unwrap_or(DEFAULT_THRESHOLD)
        .clamp(0.05, 1.0);
    format!("{t:.2}")
}

fn pairs_from_raw(raw: RawResult) -> Vec<DuplicatePair> {
    raw.pairs
        .unwrap_or_default()
        .into_iter()
        .map(|p| DuplicatePair {
            a_id: p.issue_a_id,
            a_title: p.issue_a_title,
            b_id: p.issue_b_id,
            b_title: p.issue_b_title,
            similarity: p.similarity,
        })
        .collect()
}

/// Run `bd find-duplicates --threshold <t> --json` in `cwd` (open
/// issues, the mechanical method). Strongest pairs first, as bd sorts.
#[tauri::command]
pub async fn bd_find_duplicates(
    cwd: String,
    threshold: Option<f64>,
) -> BdResult<Vec<DuplicatePair>> {
    let t = threshold_arg(threshold);
    let raw: RawResult = runner::run_bd_envelope(
        &["find-duplicates", "--threshold", &t, "--json"],
        Path::new(&cwd),
    )
    .await?;
    Ok(pairs_from_raw(raw))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn threshold_defaults_and_clamps() {
        assert_eq!(threshold_arg(None), "0.50");
        assert_eq!(threshold_arg(Some(0.3)), "0.30");
        assert_eq!(threshold_arg(Some(0.0)), "0.05");
        assert_eq!(threshold_arg(Some(7.0)), "1.00");
        assert_eq!(threshold_arg(Some(f64::NAN)), "0.50");
    }

    #[test]
    fn pairs_map_from_bd_json() {
        let raw: RawResult = serde_json::from_value(serde_json::json!({
            "count": 1,
            "method": "mechanical",
            "pairs": [{
                "issue_a_id": "x-1", "issue_a_title": "Safari login",
                "issue_b_id": "x-2", "issue_b_title": "Login on Safari",
                "method": "mechanical", "similarity": 0.58
            }]
        }))
        .unwrap();
        assert_eq!(
            pairs_from_raw(raw),
            vec![DuplicatePair {
                a_id: "x-1".into(),
                a_title: "Safari login".into(),
                b_id: "x-2".into(),
                b_title: "Login on Safari".into(),
                similarity: 0.58,
            }]
        );
        let empty: RawResult = serde_json::from_value(serde_json::json!({"pairs": null})).unwrap();
        assert!(pairs_from_raw(empty).is_empty());
    }
}
