//! GitHub bridge (wave «Collier verbindet», package 1): `bd github`
//! status, configuration and sync.
//!
//! bd 1.4.2 answers every `bd github` command in plain text, even with
//! `--json` and in envelope mode, so this module reads the lines bd
//! prints:
//! - status: `Token:      prox****` / `(not set)`, `Owner:`, `Repository:`
//! - dry run: `[dry-run] Would create in GitHub: <title>`,
//!   `[dry-run] Would update local issue: <n> - <title>`, …
//! - result: `✓ Pulled N issues (X created, Y updated)`,
//!   `✓ Pushed N issues` (sometimes with the same counts).
//!
//! The token: bd reads `GITHUB_TOKEN` or `github.token` from its user
//! config, and refuses to write the token into a git-tracked
//! `.beads/config.yaml`. Collier never stores a token. When Collier's
//! own environment has no `GITHUB_TOKEN` (the usual case for an app
//! started from the Finder), it borrows the GitHub CLI's token
//! (`gh auth token`) for the one bd call.
//!
//! A sync can overwrite local edits: with the default «newer wins» a
//! GitHub issue touched after the local change replaces it. The view
//! therefore always shows a dry run before it syncs.

use crate::beads::lock::WriteLock;
use crate::beads::{runner, BdError, BdResult};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Where the token for `bd github` comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum TokenSource {
    /// `GITHUB_TOKEN` in Collier's environment.
    Environment,
    /// Borrowed from the GitHub CLI (`gh auth token`).
    GithubCli,
    /// `github.token` in bd's user config.
    BdConfig,
    Missing,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GithubStatus {
    /// `owner/repo`, when both are configured.
    pub repository: Option<String>,
    pub token_source: TokenSource,
    /// Repository and token are both there: a sync can run.
    pub ready: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum GithubDirection {
    Both,
    PullOnly,
    PushOnly,
}

/// What wins when an issue changed on both sides.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum GithubConflict {
    Newer,
    Local,
    Github,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum PlannedAction {
    CreateOnGithub,
    UpdateOnGithub,
    CreateLocal,
    UpdateLocal,
    Other,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PlannedChange {
    pub action: PlannedAction,
    /// The issue's title as bd prints it (whole line for `Other`).
    pub title: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SyncCounts {
    pub total: u32,
    pub created: Option<u32>,
    pub updated: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GithubSyncOutcome {
    pub dry_run: bool,
    /// What a dry run would do; empty after a real sync.
    pub planned: Vec<PlannedChange>,
    pub pulled: Option<SyncCounts>,
    pub pushed: Option<SyncCounts>,
    /// bd's `Warning:` lines (an item it could not fetch, …).
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct StatusLines {
    has_token: bool,
    owner: Option<String>,
    repo: Option<String>,
}

fn field<'a>(text: &'a str, name: &str) -> Option<&'a str> {
    text.lines().find_map(|line| {
        line.trim()
            .strip_prefix(name)
            .and_then(|rest| rest.strip_prefix(':'))
            .map(str::trim)
    })
}

fn configured(value: Option<&str>) -> Option<String> {
    value
        .filter(|v| !v.is_empty() && !v.starts_with('('))
        .map(str::to_owned)
}

fn parse_status(text: &str) -> StatusLines {
    StatusLines {
        has_token: configured(field(text, "Token")).is_some(),
        owner: configured(field(text, "Owner")),
        repo: configured(field(text, "Repository")),
    }
}

fn repository(lines: &StatusLines) -> Option<String> {
    let repo = lines.repo.as_deref()?;
    if repo.contains('/') {
        return Some(repo.to_owned());
    }
    Some(format!("{}/{repo}", lines.owner.as_deref()?))
}

/// `"12 issues (3 created, 9 updated)"` after `Pulled`/`Pushed`.
fn parse_counts(rest: &str) -> Option<SyncCounts> {
    let mut words = rest.split_whitespace();
    let total = words.next()?.parse().ok()?;
    let count_before = |label: &str| {
        let (before, _) = rest.split_once(label)?;
        before
            .rsplit(|c: char| !c.is_ascii_digit())
            .find(|s| !s.is_empty())?
            .parse()
            .ok()
    };
    Some(SyncCounts {
        total,
        created: count_before(" created"),
        updated: count_before(" updated"),
    })
}

fn planned_change(rest: &str) -> PlannedChange {
    let (head, title) = rest.split_once(':').unwrap_or((rest, ""));
    let head = head.to_ascii_lowercase();
    let create = head.contains("create");
    let update = head.contains("update");
    let action = match (head.contains("github"), head.contains("local")) {
        (true, _) if create => PlannedAction::CreateOnGithub,
        (true, _) if update => PlannedAction::UpdateOnGithub,
        (false, true) if create => PlannedAction::CreateLocal,
        (false, true) if update => PlannedAction::UpdateLocal,
        _ => PlannedAction::Other,
    };
    let title = title.trim();
    let title = match action {
        // `Would update local issue: 1 - Title`: drop the GitHub number.
        PlannedAction::UpdateLocal | PlannedAction::CreateLocal => title
            .split_once(" - ")
            .filter(|(n, _)| n.chars().all(|c| c.is_ascii_digit()))
            .map_or(title, |(_, t)| t),
        PlannedAction::Other => rest.trim(),
        _ => title,
    };
    PlannedChange {
        action,
        title: title.to_owned(),
    }
}

fn parse_sync(text: &str, dry_run: bool) -> GithubSyncOutcome {
    let mut outcome = GithubSyncOutcome {
        dry_run,
        planned: Vec::new(),
        pulled: None,
        pushed: None,
        warnings: Vec::new(),
    };
    for line in text.lines().map(str::trim) {
        let unmarked = line.trim_start_matches(['✓', '✔']).trim_start();
        if let Some(rest) = line.strip_prefix("[dry-run] Would ") {
            outcome.planned.push(planned_change(rest));
        } else if let Some(rest) = unmarked.strip_prefix("Pulled ") {
            outcome.pulled = parse_counts(rest);
        } else if let Some(rest) = unmarked.strip_prefix("Pushed ") {
            outcome.pushed = parse_counts(rest);
        } else if let Some(rest) = line.strip_prefix("Warning:") {
            outcome.warnings.push(rest.trim().to_owned());
        }
    }
    outcome
}

/// `owner/repo` with GitHub's allowed characters.
fn is_repository(value: &str) -> bool {
    let Some((owner, repo)) = value.split_once('/') else {
        return false;
    };
    let owner_ok = !owner.is_empty()
        && !owner.starts_with('-')
        && owner.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    let repo_ok = !repo.is_empty()
        && !repo.starts_with('-')
        && repo
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    owner_ok && repo_ok
}

/// bd ids: no leading dash, no commas or whitespace.
fn is_issue_id(id: &str) -> bool {
    !id.is_empty() && !id.starts_with('-') && !id.chars().any(|c| c == ',' || c.is_whitespace())
}

fn has_env_token() -> bool {
    std::env::var("GITHUB_TOKEN").is_ok_and(|t| !t.trim().is_empty())
}

/// The GitHub CLI's token, if `gh` is installed and signed in.
async fn gh_token() -> Option<String> {
    let gh = runner::find_tool("gh").await?;
    let output = tokio::time::timeout(
        Duration::from_secs(5),
        tokio::process::Command::new(gh)
            .args(["auth", "token"])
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
    let token = String::from_utf8(output.stdout).ok()?.trim().to_owned();
    (!token.is_empty()).then_some(token)
}

/// The token to hand to bd for this call, and where it came from
/// (`None` = bd finds its own or none).
async fn borrowed_token() -> (Option<TokenSource>, Option<String>) {
    if has_env_token() {
        return (Some(TokenSource::Environment), None);
    }
    match gh_token().await {
        Some(token) => (Some(TokenSource::GithubCli), Some(token)),
        None => (None, None),
    }
}

async fn run_github(args: &[&str], cwd: &Path, token: Option<&str>) -> BdResult<String> {
    let env: Vec<(&str, &str)> = token.map(|t| ("GITHUB_TOKEN", t)).into_iter().collect();
    let output = runner::run_bd_network_with_env(args, cwd, &env).await?;
    Ok(match output {
        runner::BdOutput::Text { value } => value,
        runner::BdOutput::Json { value } => value.to_string(),
    })
}

async fn status_at(path: &Path) -> BdResult<GithubStatus> {
    let (source, token) = borrowed_token().await;
    let text = run_github(&["github", "status"], path, token.as_deref()).await?;
    let lines = parse_status(&text);
    let token_source = match (source, lines.has_token) {
        (Some(source), _) => source,
        (None, true) => TokenSource::BdConfig,
        (None, false) => TokenSource::Missing,
    };
    let repository = repository(&lines);
    Ok(GithubStatus {
        ready: repository.is_some() && token_source != TokenSource::Missing,
        repository,
        token_source,
    })
}

/// `bd github status`: the configured repository and the token source.
#[tauri::command]
pub async fn bd_github_status(cwd: String) -> BdResult<GithubStatus> {
    status_at(&PathBuf::from(cwd)).await
}

/// Links the workspace to a GitHub repository
/// (`bd config set github.repository owner/repo`, in the project's
/// `.beads/config.yaml`). Returns the status afterwards.
#[tauri::command]
pub async fn bd_github_set_repository(
    cwd: String,
    repository: String,
    write_lock: tauri::State<'_, WriteLock>,
) -> BdResult<GithubStatus> {
    let repository = repository.trim();
    if !is_repository(repository) {
        return Err(BdError::InvalidInput {
            message: format!("not an owner/repo name: {repository:?}"),
        });
    }
    let path = PathBuf::from(&cwd);
    runner::run_bd_locked(
        &write_lock,
        &["config", "set", "github.repository", repository, "--json"],
        &path,
    )
    .await?;
    status_at(&path).await
}

/// `bd github sync`. `issues` limits the sync to those beads (empty =
/// all). A dry run changes nothing and lists what would happen.
#[tauri::command]
pub async fn bd_github_sync(
    cwd: String,
    direction: GithubDirection,
    conflict: GithubConflict,
    dry_run: bool,
    issues: Vec<String>,
    write_lock: tauri::State<'_, WriteLock>,
) -> BdResult<GithubSyncOutcome> {
    if let Some(bad) = issues.iter().find(|id| !is_issue_id(id)) {
        return Err(BdError::InvalidInput {
            message: format!("invalid issue id: {bad:?}"),
        });
    }
    let path = PathBuf::from(&cwd);
    let joined = issues.join(",");
    let mut args = vec!["github", "sync"];
    match direction {
        GithubDirection::Both => {}
        GithubDirection::PullOnly => args.push("--pull-only"),
        GithubDirection::PushOnly => args.push("--push-only"),
    }
    args.push(match conflict {
        GithubConflict::Newer => "--prefer-newer",
        GithubConflict::Local => "--prefer-local",
        GithubConflict::Github => "--prefer-github",
    });
    if !issues.is_empty() {
        args.extend(["--issues", joined.as_str()]);
    }
    if dry_run {
        args.push("--dry-run");
    }
    let (_, token) = borrowed_token().await;
    // A real sync writes the local database: hold the workspace's
    // write lock like every other write (a dry run reads only).
    let _guard = if dry_run {
        None
    } else {
        Some(
            write_lock
                .try_acquire_write(&path, Duration::from_secs(30))
                .await?,
        )
    };
    let text = run_github(&args, &path, token.as_deref()).await?;
    Ok(parse_sync(&text, dry_run))
}

#[cfg(test)]
mod tests {
    use super::*;

    const STATUS_SET: &str = "GitHub Configuration\n====================\nToken:      prox****\nOwner:      gardenbaum\nRepository: collier-sync-test\n\nStatus: ✓ Configured\n";
    const STATUS_UNSET: &str = "GitHub Configuration\n====================\nToken:      (not set)\nOwner:      (not set)\nRepository: (not set)\n\nStatus: ❌ Not configured\n";

    #[test]
    fn reads_the_status_lines() {
        let set = parse_status(STATUS_SET);
        assert!(set.has_token);
        assert_eq!(
            repository(&set).as_deref(),
            Some("gardenbaum/collier-sync-test")
        );
        let unset = parse_status(STATUS_UNSET);
        assert!(!unset.has_token);
        assert_eq!(repository(&unset), None);
        let combined = parse_status("Token: x\nRepository: a/b\n");
        assert_eq!(repository(&combined).as_deref(), Some("a/b"));
    }

    #[test]
    fn reads_a_dry_run() {
        let text = "Dry run mode - no changes will be made\n\n  [dry-run] Would update local issue: 1 - Erstes Test-Issue\n  [dry-run] Would update in GitHub: Erstes Test-Issue (geändert)\n  [dry-run] Would create in GitHub: Neu: mit Doppelpunkt\n  [dry-run] Would create 2 dependencies\n\nRun without --dry-run to apply changes\n";
        let outcome = parse_sync(text, true);
        assert!(outcome.dry_run);
        assert_eq!(
            outcome.planned,
            vec![
                PlannedChange {
                    action: PlannedAction::UpdateLocal,
                    title: "Erstes Test-Issue".into()
                },
                PlannedChange {
                    action: PlannedAction::UpdateOnGithub,
                    title: "Erstes Test-Issue (geändert)".into()
                },
                PlannedChange {
                    action: PlannedAction::CreateOnGithub,
                    title: "Neu: mit Doppelpunkt".into()
                },
                PlannedChange {
                    action: PlannedAction::Other,
                    title: "create 2 dependencies".into()
                },
            ]
        );
    }

    #[test]
    fn reads_the_result_lines() {
        let text = "✓ Pulled 3 issues (1 created, 2 updated)\n✓ Pushed 1 issues\nWarning: Failed to fetch 7: not found\n";
        let outcome = parse_sync(text, false);
        assert_eq!(
            outcome.pulled,
            Some(SyncCounts {
                total: 3,
                created: Some(1),
                updated: Some(2)
            })
        );
        assert_eq!(
            outcome.pushed,
            Some(SyncCounts {
                total: 1,
                created: None,
                updated: None
            })
        );
        assert_eq!(outcome.warnings, vec!["Failed to fetch 7: not found"]);
        assert!(outcome.planned.is_empty());
    }

    #[test]
    fn validates_repositories_and_ids() {
        assert!(is_repository("gardenbaum/collier-sync-test"));
        assert!(is_repository("a-b/c.d_e"));
        assert!(!is_repository("gardenbaum"));
        assert!(!is_repository("-x/y"));
        assert!(!is_repository("a/b/c"));
        assert!(!is_repository("a/ b"));
        assert!(is_issue_id("Collier-a1b"));
        assert!(!is_issue_id("--all"));
        assert!(!is_issue_id("a,b"));
        assert!(!is_issue_id(""));
    }
}
