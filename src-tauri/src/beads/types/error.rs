//! `BdError`, the one error type of every command.

use serde::{Deserialize, Serialize};
use specta::Type;

// ============================================================================
// BdError & BdResult
// ============================================================================

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(tag = "type")]
pub enum BdError {
    NotFound {
        id: String,
    },
    SchemaMismatch {
        message: String,
    },
    BdNotInPath,
    Timeout {
        seconds: u64,
    },
    NonZeroExit {
        code: i32,
        stdout: String,
        stderr: String,
    },
    PermissionDenied {
        path: String,
    },
    DoltOnly {
        message: String,
    },
    ParseError {
        message: String,
    },
    IoError {
        message: String,
    },
    AlreadyLocked {
        repo_path: String,
    },
    NotARepo {
        path: String,
    },
    /// A write ran but its outcome is unknown (C06): it may or may
    /// not have committed (`reason`: `timeout`, `invalid_response`).
    /// Never retried automatically; the UI reconciles `repo_path`.
    WriteUnclear {
        repo_path: String,
        reason: String,
    },
    /// Collier refused the input before running bd (or bd answered a
    /// store with a read, see `memories::remembered`).
    InvalidInput {
        message: String,
    },
    /// bd 1.5+ refuses the database until its schema is migrated, or
    /// a newer bd migrated it (`beads::migrate`).
    SchemaGated {
        gate: crate::beads::migrate::SchemaGate,
    },
    /// bd 1.5+ refused to reassign an issue another actor holds as a
    /// live in-progress claim. Retrying with `take_over` passes
    /// `--force` (wave 2027 C5).
    ClaimHeld {
        id: String,
        holder: String,
    },
}

pub type BdResult<T> = Result<T, BdError>;
