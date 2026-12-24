//! Origin of an issue (wave «Collier verbindet», package 2):
//! `bd provenance` binds an issue to commits, pull requests, branches
//! and other external artifacts.
//!
//! - `bd provenance log <id>` lists an issue's events.
//! - `bd provenance by-ref <ref>` answers «which issue is this commit
//!   or PR about?».
//! - `bd provenance record` is idempotent: the event id is derived from
//!   source, issue, kind and ref, so recording the same link twice is a
//!   no-op (`inserted: false`).
//!
//! bd wants a full 40-character lowercase SHA for `git-sha`. Collier
//! accepts short SHAs and resolves them with `git rev-parse` in the
//! workspace, so a hash copied from `git log --oneline` works.

use crate::beads::lock::WriteLock;
use crate::beads::{runner, BdError, BdResult};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Collier's `--source` for events it records.
const SOURCE: &str = "collier";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProvenanceEvent {
    pub id: String,
    pub issue_id: String,
    /// `commit`, `land`, `claim`, … (bd's kinds; free text from other
    /// producers is kept as is).
    pub kind: String,
    pub reference: Option<String>,
    /// `git-sha`, `pr`, `branch`, `work-id`, `transcript`.
    pub ref_kind: Option<String>,
    pub source: String,
    pub actor: Option<String>,
    pub created_at: Option<String>,
}

/// bd's raw event as `log --json` / `by-ref --json` print it.
#[derive(Debug, Deserialize)]
struct RawEvent {
    id: String,
    issue_id: String,
    kind: String,
    #[serde(default, rename = "ref")]
    reference: Option<String>,
    #[serde(default)]
    ref_kind: Option<String>,
    #[serde(default)]
    source: Option<String>,
    #[serde(default)]
    actor: Option<String>,
    #[serde(default)]
    created_at: Option<String>,
}

impl From<RawEvent> for ProvenanceEvent {
    fn from(raw: RawEvent) -> Self {
        let blank = |v: Option<String>| v.filter(|s| !s.is_empty());
        Self {
            id: raw.id,
            issue_id: raw.issue_id,
            kind: raw.kind,
            reference: blank(raw.reference),
            ref_kind: blank(raw.ref_kind),
            source: raw.source.unwrap_or_default(),
            actor: blank(raw.actor),
            created_at: blank(raw.created_at),
        }
    }
}

/// Event kinds Collier offers. bd knows more (`cut`, `suspend`, …) that
/// orchestrators record; Collier shows those but does not offer them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ProvenanceKind {
    Commit,
    Land,
    Used,
    Handoff,
}

impl ProvenanceKind {
    fn as_bd(self) -> &'static str {
        match self {
            Self::Commit => "commit",
            Self::Land => "land",
            Self::Used => "used",
            Self::Handoff => "handoff",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum RefKind {
    GitSha,
    Pr,
    Branch,
    WorkId,
    Transcript,
}

impl RefKind {
    fn as_bd(self) -> &'static str {
        match self {
            Self::GitSha => "git-sha",
            Self::Pr => "pr",
            Self::Branch => "branch",
            Self::WorkId => "work-id",
            Self::Transcript => "transcript",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RecordOutcome {
    /// False when the same link was already recorded.
    pub inserted: bool,
    /// The reference as stored (a short SHA comes back in full).
    pub reference: String,
    pub ref_kind: RefKind,
}

fn is_hex(s: &str) -> bool {
    !s.is_empty() && s.chars().all(|c| c.is_ascii_hexdigit())
}

fn is_full_sha(s: &str) -> bool {
    s.len() == 40 && is_hex(s)
}

fn is_short_sha(s: &str) -> bool {
    (7..40).contains(&s.len()) && is_hex(s)
}

/// A pull or merge request URL (GitHub, GitLab, Gitea/Forgejo).
fn is_pr_url(s: &str) -> bool {
    (s.starts_with("https://") || s.starts_with("http://"))
        && ["/pull/", "/pulls/", "/merge_requests/"]
            .iter()
            .any(|p| s.contains(p))
}

/// The kind bd should store `reference` as, when the user picked none.
fn detect_ref_kind(reference: &str) -> RefKind {
    if is_full_sha(reference) || is_short_sha(reference) {
        RefKind::GitSha
    } else if is_pr_url(reference) {
        RefKind::Pr
    } else {
        RefKind::Branch
    }
}

fn reject(message: String) -> BdError {
    BdError::InvalidInput { message }
}

/// `git rev-parse --verify <sha>^{commit}` in the workspace: the full
/// lowercase SHA, or `None` when git does not know the commit.
async fn resolve_sha(cwd: &Path, short: &str) -> Option<String> {
    // bd's PATH first (finds Homebrew git on a Finder launch), then
    // Collier's own.
    let git = match runner::find_tool("git").await {
        Some(git) => git,
        None => which::which("git").ok()?,
    };
    let spec = format!("{short}^{{commit}}");
    let output = tokio::time::timeout(
        Duration::from_secs(5),
        tokio::process::Command::new(git)
            .args(["rev-parse", "--verify", "--quiet", &spec])
            .current_dir(cwd)
            .stdin(std::process::Stdio::null())
            .kill_on_drop(true)
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    if !output.status.success() {
        return None;
    }
    let sha = String::from_utf8(output.stdout).ok()?.trim().to_lowercase();
    is_full_sha(&sha).then_some(sha)
}

/// The reference bd will accept: trimmed, SHAs in full and lowercase.
async fn normalize(cwd: &Path, reference: &str, kind: RefKind) -> BdResult<String> {
    let reference = reference.trim();
    if reference.is_empty() || reference.starts_with('-') {
        return Err(reject(format!("invalid reference: {reference:?}")));
    }
    if kind != RefKind::GitSha {
        return Ok(reference.to_owned());
    }
    if is_full_sha(reference) {
        return Ok(reference.to_lowercase());
    }
    if !is_short_sha(reference) {
        return Err(reject(format!("not a commit hash: {reference:?}")));
    }
    resolve_sha(cwd, reference)
        .await
        .ok_or_else(|| reject(format!("commit {reference} not found in this repository")))
}

fn require_id(issue_id: &str) -> BdResult<()> {
    if issue_id.is_empty() || issue_id.starts_with('-') {
        return Err(reject(format!("invalid issue id: {issue_id:?}")));
    }
    Ok(())
}

async fn events(args: &[&str], cwd: &Path) -> BdResult<Vec<ProvenanceEvent>> {
    let raw: Option<Vec<RawEvent>> = runner::run_bd_envelope(args, cwd).await?;
    Ok(raw
        .unwrap_or_default()
        .into_iter()
        .map(ProvenanceEvent::from)
        .collect())
}

/// `bd provenance log <id> --json`, newest first.
#[tauri::command]
pub async fn bd_provenance_log(cwd: String, issue_id: String) -> BdResult<Vec<ProvenanceEvent>> {
    require_id(&issue_id)?;
    let mut list = events(
        &["provenance", "log", &issue_id, "--json"],
        &PathBuf::from(cwd),
    )
    .await?;
    list.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(list)
}

/// `bd provenance by-ref <ref> --json`: the events bound to a commit,
/// PR or branch. A short SHA is resolved first; one git does not know
/// is looked up as typed.
#[tauri::command]
pub async fn bd_provenance_by_ref(
    cwd: String,
    reference: String,
) -> BdResult<Vec<ProvenanceEvent>> {
    let path = PathBuf::from(cwd);
    let typed = reference.trim();
    if typed.is_empty() || typed.starts_with('-') {
        return Err(reject(format!("invalid reference: {typed:?}")));
    }
    let lookup = if is_short_sha(typed) {
        resolve_sha(&path, typed)
            .await
            .unwrap_or_else(|| typed.to_owned())
    } else if is_full_sha(typed) {
        typed.to_lowercase()
    } else {
        typed.to_owned()
    };
    events(&["provenance", "by-ref", &lookup, "--json"], &path).await
}

/// `bd provenance record`: links the issue to `reference`. Without
/// `ref_kind` Collier picks one (SHA, PR URL, otherwise branch).
#[tauri::command]
pub async fn bd_provenance_record(
    cwd: String,
    issue_id: String,
    kind: ProvenanceKind,
    reference: String,
    ref_kind: Option<RefKind>,
    write_lock: tauri::State<'_, WriteLock>,
) -> BdResult<RecordOutcome> {
    require_id(&issue_id)?;
    let path = PathBuf::from(&cwd);
    let ref_kind = ref_kind.unwrap_or_else(|| detect_ref_kind(reference.trim()));
    let reference = normalize(&path, &reference, ref_kind).await?;
    let output = runner::run_bd_locked(
        &write_lock,
        &[
            "provenance",
            "record",
            "--issue",
            &issue_id,
            "--kind",
            kind.as_bd(),
            "--source",
            SOURCE,
            "--ref",
            &reference,
            "--ref-kind",
            ref_kind.as_bd(),
            "--json",
        ],
        &path,
    )
    .await?;
    let inserted = match &output {
        runner::BdOutput::Json { value } => value
            .get("data")
            .unwrap_or(value)
            .get("inserted")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(true),
        runner::BdOutput::Text { .. } => true,
    };
    Ok(RecordOutcome {
        inserted,
        reference,
        ref_kind,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_bd_events() {
        let raw: Vec<RawEvent> = serde_json::from_value(json!([{
            "id": "8f7c",
            "issue_id": "gt-f6e",
            "kind": "land",
            "ref": "https://github.com/o/r/pull/349",
            "ref_kind": "pr",
            "source": "collier",
            "created_at": "2026-12-24T07:45:21Z"
        }, {
            "id": "a1",
            "issue_id": "gt-f6e",
            "kind": "claim",
            "ref": "",
            "source": "orchestrator"
        }]))
        .unwrap();
        let events: Vec<ProvenanceEvent> = raw.into_iter().map(Into::into).collect();
        assert_eq!(
            events[0].reference.as_deref(),
            Some("https://github.com/o/r/pull/349")
        );
        assert_eq!(events[0].ref_kind.as_deref(), Some("pr"));
        assert_eq!(events[1].reference, None);
        assert_eq!(events[1].ref_kind, None);
        assert_eq!(events[1].created_at, None);
    }

    #[test]
    fn detects_reference_kinds() {
        assert_eq!(detect_ref_kind("70cff0a"), RefKind::GitSha);
        assert_eq!(
            detect_ref_kind("70cff0a1e2b3c4d5e6f708192a3b4c5d6e7f8091"),
            RefKind::GitSha
        );
        assert_eq!(
            detect_ref_kind("https://github.com/o/r/pull/12"),
            RefKind::Pr
        );
        assert_eq!(
            detect_ref_kind("https://gitlab.com/o/r/-/merge_requests/3"),
            RefKind::Pr
        );
        assert_eq!(detect_ref_kind("feature/login"), RefKind::Branch);
        assert_eq!(
            detect_ref_kind("abc"),
            RefKind::Branch,
            "too short for a SHA"
        );
    }

    #[tokio::test]
    async fn normalizes_references() {
        let here = Path::new(".");
        let full = "70CFF0A1E2B3C4D5E6F708192A3B4C5D6E7F8091";
        assert_eq!(
            normalize(here, full, RefKind::GitSha).await.unwrap(),
            full.to_lowercase()
        );
        assert!(normalize(here, "feature/x", RefKind::GitSha).await.is_err());
        assert!(normalize(here, "--all", RefKind::Branch).await.is_err());
        assert!(normalize(here, "  ", RefKind::Pr).await.is_err());
        assert_eq!(
            normalize(here, " main ", RefKind::Branch).await.unwrap(),
            "main"
        );
    }

    #[tokio::test]
    async fn resolves_a_short_sha_in_a_git_repository() {
        let dir = tempfile::tempdir().unwrap();
        let git = |args: &[&str]| {
            std::process::Command::new("git")
                .args(args)
                .current_dir(dir.path())
                .output()
                .unwrap()
        };
        git(&["init", "-q"]);
        git(&[
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@example.com",
            "commit",
            "-q",
            "--allow-empty",
            "-m",
            "x",
        ]);
        let full = String::from_utf8(git(&["rev-parse", "HEAD"]).stdout).unwrap();
        let full = full.trim();
        let resolved = normalize(dir.path(), &full[..8], RefKind::GitSha)
            .await
            .unwrap();
        assert_eq!(resolved, full);
        assert!(normalize(dir.path(), "deadbeef", RefKind::GitSha)
            .await
            .is_err());
    }
}
