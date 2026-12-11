//! bd JSON envelope helpers.
//!
//! `bd --json` returns `{ schema_version: number, data: T }`.
//! [`extract`] parses `data` into any `T`; list-style commands use
//! [`extract_list`] / [`parse_list`] so all of them agree on what an
//! empty list looks like. The per-command files stay focused on argv
//! construction and filter semantics.

use serde::de::DeserializeOwned;
use serde_json::Value;

use crate::beads::{BdError, BdResult, Issue};

/// Deserialise a bd list payload into `Vec<T>`.
///
/// bd prints `null` instead of `[]` for some empty lists (bd 1.3.4:
/// `bd gate list --json` with no gates gives `"data": null`), so
/// `null` is an empty list. Any other shape that isn't a `T` array
/// is a `ParseError` naming `what`.
pub(super) fn parse_list<T: DeserializeOwned>(raw: Value, what: &str) -> BdResult<Vec<T>> {
    if raw.is_null() {
        return Ok(Vec::new());
    }
    serde_json::from_value(raw).map_err(|e| BdError::ParseError {
        message: format!("failed to parse {what}: {e}"),
    })
}

/// Move the `data` field out of a bd JSON envelope (`None` when the
/// value is not an object or has no `data`).
pub(super) fn take_data(output: Value) -> Option<Value> {
    match output {
        Value::Object(mut map) => map.remove("data"),
        _ => None,
    }
}

/// [`take_data`], with a missing `data` field (CLI drift, malformed
/// response) as a `ParseError`.
fn require_data(output: Value) -> BdResult<Value> {
    take_data(output).ok_or_else(|| BdError::ParseError {
        message: "missing 'data' field in JSON envelope".to_string(),
    })
}

/// Take the `data` field out of a bd JSON envelope and deserialise it
/// into `T`. A missing `data` field or a `data` that doesn't match
/// `T` is a `ParseError`.
pub(super) fn extract<T: DeserializeOwned>(output: Value) -> BdResult<T> {
    serde_json::from_value(require_data(output)?).map_err(|e| BdError::ParseError {
        message: format!("failed to parse from 'data' field: {e}"),
    })
}

/// Take the `data` field out of a bd JSON envelope and parse it with
/// [`parse_list`]. A missing `data` field is a `ParseError`.
pub(super) fn extract_list<T: DeserializeOwned>(output: Value, what: &str) -> BdResult<Vec<T>> {
    parse_list(require_data(output)?, what)
}

/// Extract the `data: Vec<Issue>` array from a bd JSON envelope
/// (`data: null` is an empty list).
pub(super) fn extract_issues(output: Value) -> BdResult<Vec<Issue>> {
    Ok(extract::<Option<Vec<Issue>>>(output)?.unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::beads::test_fixture::sample_issue_envelope;

    // ponytail: byte-identical tests previously lived as vestigial copies
    // in `ready_blocked.rs` (lines 54-83) and `search_query.rs` (lines
    // 35-64). Moved here so the helper's own definition site owns its
    // tests; caller modules exercise it indirectly through the public
    // `runner::run_bd_issues` pipeline (covered by frontend e2e).

    #[test]
    fn test_extract_issues_parses_valid_envelope() {
        let envelope = sample_issue_envelope("beads-1", "Test issue");
        let issues = extract_issues(envelope).expect("should parse");
        assert_eq!(issues.len(), 1);
        assert_eq!(issues[0].id, "beads-1");
    }

    #[test]
    fn test_extract_issues_returns_error_on_missing_data_field() {
        let envelope = serde_json::json!({
            "schema_version": 1
        });

        let result = extract_issues(envelope);
        assert!(result.is_err());
    }

    #[test]
    fn test_extract_issues_returns_error_on_invalid_data_shape() {
        let envelope = serde_json::json!({
            "schema_version": 1,
            "data": { "not": "an array" }
        });

        let result = extract_issues(envelope);
        assert!(result.is_err());
    }

    /// bd prints `"data": null` for some empty lists (bd 1.3.4
    /// `bd gate list --json`); every list parser reads it as empty.
    #[test]
    fn test_extract_list_treats_null_data_as_empty() {
        let envelope = serde_json::json!({ "schema_version": 1, "data": null });
        let issues = extract_issues(envelope).expect("null data is an empty list");
        assert!(issues.is_empty());
    }
}
