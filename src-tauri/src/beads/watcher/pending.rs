//! Writes in flight, as the engine sees them (Native-02 C3).
//!
//! The frontend shows one view of a workspace: the confirmed rows of
//! the last read, with the rows of writes that are not confirmed yet
//! laid over them. Rust keeps both, so no row a batch carries can
//! undo an edit on screen:
//!
//! 1. A write starts with the row the user should see
//!    ([`PendingWrites::begin`]). It goes out at once and covers the
//!    confirmed row in every batch from then on.
//! 2. bd answers. A refused write gives the confirmed row back at
//!    once; an accepted one shows bd's answer; an unclear one (a
//!    timeout) keeps the row shown ([`PendingWrites::end`]).
//! 3. A read that started after the write ended confirms it: the row
//!    over the snapshot is dropped ([`PendingWrites::confirmed_by`]).
//!
//! Plain data, no Tauri, no clock: the caller passes the workspace
//! generation ([`crate::beads::read_share`]).

use std::collections::HashMap;

use crate::beads::types::IssueRow;
use crate::beads::watch_batch::WatcherBatch;

/// How a write ended.
#[derive(Debug, Clone, PartialEq)]
pub enum WriteEnd {
    /// bd accepted it and answered with the issue.
    Accepted(Box<IssueRow>),
    /// bd refused it: nothing changed.
    Refused,
    /// No answer (a timeout, an unreadable answer): it may have
    /// committed.
    Unclear,
}

/// What to send after [`PendingWrites::end`].
#[derive(Debug, Clone, PartialEq)]
pub enum Ended {
    /// Show this row (bd's answer).
    Show(Box<IssueRow>),
    /// Show the confirmed row again (the write was refused).
    Confirmed,
    /// Nothing new to show.
    Nothing,
}

#[derive(Debug, Clone)]
struct Overlay {
    /// The row to show instead of the confirmed one.
    row: IssueRow,
    /// Writes started with a row and not ended.
    in_flight: u32,
    /// Workspace generation after the last write ended; a read that
    /// started at or after it has seen that write.
    settled: Option<u64>,
}

/// The rows laid over the snapshot, by issue id.
#[derive(Debug, Default)]
pub struct PendingWrites {
    overlays: HashMap<String, Overlay>,
}

impl PendingWrites {
    /// A write starts; `row` is what the user should see meanwhile.
    pub fn begin(&mut self, row: IssueRow) {
        let in_flight = self.overlays.get(&row.id).map_or(0, |o| o.in_flight);
        self.overlays.insert(
            row.id.clone(),
            Overlay {
                row,
                in_flight: in_flight + 1,
                settled: None,
            },
        );
    }

    /// A write to `id` ended at workspace generation `generation`.
    /// `began` says whether [`Self::begin`] was called for it.
    pub fn end(&mut self, id: &str, began: bool, end: WriteEnd, generation: u64) -> Ended {
        if let Some(overlay) = self.overlays.get_mut(id) {
            if began {
                overlay.in_flight = overlay.in_flight.saturating_sub(1);
            }
            if overlay.in_flight > 0 {
                // A later write to the same issue is still running:
                // its row stays on screen.
                return Ended::Nothing;
            }
        }
        match end {
            WriteEnd::Accepted(row) => {
                self.overlays.insert(
                    id.to_string(),
                    Overlay {
                        row: (*row).clone(),
                        in_flight: 0,
                        settled: Some(generation),
                    },
                );
                Ended::Show(row)
            }
            WriteEnd::Refused => match self.overlays.remove(id) {
                Some(_) => Ended::Confirmed,
                None => Ended::Nothing,
            },
            WriteEnd::Unclear => {
                if let Some(overlay) = self.overlays.get_mut(id) {
                    overlay.settled = Some(generation);
                }
                Ended::Nothing
            }
        }
    }

    /// Drop every row a read that started at `read_generation` has
    /// confirmed, and return them (id and the row that was shown).
    pub fn confirmed_by(&mut self, read_generation: u64) -> Vec<IssueRow> {
        let ids: Vec<String> = self
            .overlays
            .iter()
            .filter(|(_, o)| o.in_flight == 0 && o.settled.is_some_and(|at| at <= read_generation))
            .map(|(id, _)| id.clone())
            .collect();
        ids.iter()
            .filter_map(|id| self.overlays.remove(id))
            .map(|overlay| overlay.row)
            .collect()
    }

    /// Lay the rows over `batch`: an issue with a write not confirmed
    /// yet keeps its row, a deleted one loses it. Sets
    /// [`WatcherBatch::pending`].
    pub fn cover(&mut self, batch: &mut WatcherBatch) {
        for id in &batch.deleted {
            self.overlays.remove(id);
        }
        if !self.overlays.is_empty() {
            for row in &mut batch.upserts {
                if let Some(overlay) = self.overlays.get(&row.id) {
                    row.clone_from(&overlay.row);
                }
            }
        }
        batch.pending = self.in_flight();
    }

    /// Ids with a write in flight, sorted.
    pub fn in_flight(&self) -> Vec<String> {
        let mut ids: Vec<String> = self
            .overlays
            .iter()
            .filter(|(_, o)| o.in_flight > 0)
            .map(|(id, _)| id.clone())
            .collect();
        ids.sort_unstable();
        ids
    }

    /// Rows laid over the snapshot.
    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.overlays.len()
    }

    #[cfg(test)]
    pub fn is_empty(&self) -> bool {
        self.overlays.is_empty()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(id: &str, title: &str) -> IssueRow {
        serde_json::from_value(serde_json::json!({
            "id": id,
            "title": title,
            "status": "open",
            "priority": 2,
            "issue_type": "task",
            "created_at": "2026-01-01T00:00:00Z",
            "updated_at": null,
            "closed_at": null,
            "owner": null,
            "assignee": null,
            "labels": [],
            "dependency_count": 0,
            "dependent_count": 0,
            "comment_count": 0,
            "parent": null,
            "external_ref": null,
            "due_at": null,
            "defer_until": null,
            "lease_expires_at": null,
            "heartbeat_at": null,
        }))
        .expect("a row")
    }

    #[test]
    fn an_accepted_write_shows_the_answer_until_a_later_read_confirms_it() {
        let mut pending = PendingWrites::default();
        pending.begin(row("a", "typed"));
        assert_eq!(pending.in_flight(), ["a"]);
        let ended = pending.end(
            "a",
            true,
            WriteEnd::Accepted(Box::new(row("a", "saved"))),
            7,
        );
        assert_eq!(ended, Ended::Show(Box::new(row("a", "saved"))));
        assert!(pending.in_flight().is_empty());
        // A read that started before the write ended proves nothing.
        assert!(pending.confirmed_by(6).is_empty());
        assert_eq!(pending.len(), 1);
        assert_eq!(pending.confirmed_by(7), [row("a", "saved")]);
        assert!(pending.is_empty());
    }

    #[test]
    fn a_refused_write_gives_the_confirmed_row_back_at_once() {
        let mut pending = PendingWrites::default();
        pending.begin(row("a", "typed"));
        assert_eq!(
            pending.end("a", true, WriteEnd::Refused, 3),
            Ended::Confirmed
        );
        assert!(pending.is_empty());
        // Refused without a row shown: nothing to take back.
        assert_eq!(
            pending.end("b", false, WriteEnd::Refused, 3),
            Ended::Nothing
        );
    }

    #[test]
    fn an_unclear_write_keeps_its_row_until_a_read_settles_it() {
        let mut pending = PendingWrites::default();
        pending.begin(row("a", "typed"));
        assert_eq!(pending.end("a", true, WriteEnd::Unclear, 5), Ended::Nothing);
        assert_eq!(pending.len(), 1);
        assert_eq!(pending.confirmed_by(5), [row("a", "typed")]);
    }

    #[test]
    fn the_later_of_two_writes_to_one_issue_stays_on_screen() {
        let mut pending = PendingWrites::default();
        pending.begin(row("a", "first"));
        pending.begin(row("a", "second"));
        // The first answer arrives while the second write runs.
        let ended = pending.end(
            "a",
            true,
            WriteEnd::Accepted(Box::new(row("a", "first"))),
            4,
        );
        assert_eq!(ended, Ended::Nothing);
        assert_eq!(pending.in_flight(), ["a"]);
        assert!(pending.confirmed_by(9).is_empty(), "still in flight");
        // Even a refusal of the first must not undo the second.
        pending.begin(row("a", "third"));
        assert_eq!(pending.end("a", true, WriteEnd::Refused, 5), Ended::Nothing);
        let ended = pending.end(
            "a",
            true,
            WriteEnd::Accepted(Box::new(row("a", "third"))),
            6,
        );
        assert_eq!(ended, Ended::Show(Box::new(row("a", "third"))));
    }

    #[test]
    fn an_answer_without_a_row_shown_first_is_laid_over_too() {
        let mut pending = PendingWrites::default();
        let ended = pending.end(
            "a",
            false,
            WriteEnd::Accepted(Box::new(row("a", "closed"))),
            2,
        );
        assert_eq!(ended, Ended::Show(Box::new(row("a", "closed"))));
        assert_eq!(pending.confirmed_by(2).len(), 1);
    }
}
