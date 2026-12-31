//! The thresholds of Collier's issue rules (Tempo-01 package 5).
//!
//! When a claim counts as orphaned, when a blocked issue needs
//! attention and when a due date is "soon" are settings, not constants
//! of the UI. They are stored with the app preferences
//! (`AppPreferences::rules`), held here for the core, and the UI keeps a
//! copy that follows every save (`preferences-changed`).
//!
//! The due-state rule itself lives here too ([`due_state`]); the UI
//! evaluates it for its badges every minute with the same thresholds,
//! and `src/test/fixtures/schedule-parity.json` holds both sides to the
//! same answers.

use std::sync::{LazyLock, RwLock};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use specta::Type;

/// The rule thresholds. Missing fields of an older preferences file
/// take their defaults.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(default)]
pub struct RuleSettings {
    /// An in-progress claim without a lease is orphaned when untouched
    /// for at least this many hours.
    pub orphan_hours: u32,
    /// A blocked issue needs attention after this many whole days.
    pub stale_blocked_days: u32,
    /// A due date within this many hours is "due soon".
    pub due_soon_hours: u32,
}

impl Default for RuleSettings {
    fn default() -> Self {
        Self {
            orphan_hours: 24,
            stale_blocked_days: 7,
            due_soon_hours: 48,
        }
    }
}

impl RuleSettings {
    /// Zero thresholds make every claim orphaned or every blocked issue
    /// stale; they fall back to the defaults.
    #[must_use]
    pub fn sanitized(self) -> Self {
        let defaults = Self::default();
        let or = |value: u32, default: u32| if value == 0 { default } else { value };
        Self {
            orphan_hours: or(self.orphan_hours, defaults.orphan_hours),
            stale_blocked_days: or(self.stale_blocked_days, defaults.stale_blocked_days),
            due_soon_hours: or(self.due_soon_hours, defaults.due_soon_hours),
        }
    }
}

static CURRENT: LazyLock<RwLock<RuleSettings>> =
    LazyLock::new(|| RwLock::new(RuleSettings::default()));

/// The thresholds in force.
pub fn current() -> RuleSettings {
    *CURRENT
        .read()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Put `rules` in force (startup, every preferences save).
pub fn set(rules: RuleSettings) {
    *CURRENT
        .write()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = rules.sanitized();
}

/// Where a due date stands at `now_ms`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DueState {
    Overdue,
    DueSoon,
    Later,
}

/// The due state of an issue with `due_at` at `now_ms`: a closed issue
/// is never overdue or due soon, a passed due date is overdue, one
/// within `due_soon_hours` (inclusive) is due soon.
pub fn due_state(
    due_at: DateTime<Utc>,
    closed: bool,
    now_ms: i64,
    due_soon_hours: u32,
) -> DueState {
    let due = due_at.timestamp_millis();
    if closed {
        DueState::Later
    } else if due < now_ms {
        DueState::Overdue
    } else if due - now_ms <= i64::from(due_soon_hours) * 3_600_000 {
        DueState::DueSoon
    } else {
        DueState::Later
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zero_thresholds_fall_back_to_the_defaults() {
        let rules = RuleSettings {
            orphan_hours: 0,
            stale_blocked_days: 3,
            due_soon_hours: 0,
        }
        .sanitized();
        assert_eq!(rules.orphan_hours, 24);
        assert_eq!(rules.stale_blocked_days, 3);
        assert_eq!(rules.due_soon_hours, 48);
    }

    #[test]
    fn missing_fields_take_their_defaults() {
        let rules: RuleSettings = serde_json::from_str(r#"{"orphan_hours":8}"#).expect("rules");
        assert_eq!(
            rules,
            RuleSettings {
                orphan_hours: 8,
                ..RuleSettings::default()
            }
        );
    }

    #[derive(Deserialize)]
    struct ParityCase {
        name: String,
        status: String,
        due_at: DateTime<Utc>,
        now: DateTime<Utc>,
        due_soon_hours: u32,
        expect: DueState,
    }

    #[derive(Deserialize)]
    struct Parity {
        cases: Vec<ParityCase>,
    }

    /// The same cases the UI's `dueState` answers in
    /// `src/lib/schedule.test.ts`.
    #[test]
    fn due_states_match_the_shared_fixture() {
        let parity: Parity = serde_json::from_str(include_str!(
            "../../../src/test/fixtures/schedule-parity.json"
        ))
        .expect("fixture");
        assert!(parity.cases.len() >= 6);
        for case in parity.cases {
            let closed = crate::beads::issue_status_is_closed(&case.status);
            assert_eq!(
                due_state(
                    case.due_at,
                    closed,
                    case.now.timestamp_millis(),
                    case.due_soon_hours
                ),
                case.expect,
                "{}",
                case.name
            );
        }
    }
}
