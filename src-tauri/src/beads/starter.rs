//! First start (wave 2027 B6): start a new beads project in a folder,
//! or open a small sample project to look around in.
//!
//! - `bd_init_project` runs `bd init` in a folder that has no `.beads`
//!   yet. bd also runs `git init` there when the folder is no git
//!   repository.
//! - `create_sample_project` puts a project with twelve issues (an
//!   epic with children, blockers, work in progress, closed work) into
//!   the app's data folder and returns its path. A second call returns
//!   the same folder, so the sample is created once.

use std::path::{Path, PathBuf};

use crate::beads::{runner, BdError, BdResult};

/// The sample's issues, in `bd export` JSONL form.
const SAMPLE_ISSUES: &str = include_str!("sample-project.jsonl");
const SAMPLE_DIR: &str = "sample-project";
/// Marker in the sample folder: the issues are in.
const SAMPLE_DONE: &str = ".collier-sample-complete";
const SAMPLE_PREFIX: &str = "demo";

/// A prefix bd accepts: lowercase letters, digits and dashes, starting
/// with a letter, at most 16 characters.
pub(crate) fn valid_prefix(prefix: &str) -> bool {
    let mut chars = prefix.chars();
    matches!(chars.next(), Some(c) if c.is_ascii_lowercase())
        && prefix.len() <= 16
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// A prefix from a folder name: «My App 2» → «my-app-2».
pub(crate) fn prefix_from_folder(path: &Path) -> String {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let mut out = String::new();
    for c in name.chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            out.push(c);
        } else if !out.is_empty() && !out.ends_with('-') {
            out.push('-');
        }
    }
    let trimmed: String = out
        .trim_start_matches(|c: char| c.is_ascii_digit() || c == '-')
        .chars()
        .take(16)
        .collect();
    let trimmed = trimmed.trim_end_matches('-').to_string();
    if valid_prefix(&trimmed) {
        trimmed
    } else {
        "work".to_string()
    }
}

fn invalid(message: String) -> BdError {
    BdError::InvalidInput { message }
}

/// Checks the folder and the prefix before bd runs.
fn init_target(path: &str, prefix: Option<&str>) -> BdResult<(PathBuf, String)> {
    let dir = PathBuf::from(path);
    if !dir.is_absolute() || !dir.is_dir() {
        return Err(invalid(format!("not a folder: {path}")));
    }
    if dir.join(".beads").exists() {
        return Err(invalid(format!("{path} is already a beads project")));
    }
    let prefix = match prefix.map(str::trim).filter(|p| !p.is_empty()) {
        Some(p) if valid_prefix(p) => p.to_string(),
        Some(p) => return Err(invalid(format!("invalid prefix: {p}"))),
        None => prefix_from_folder(&dir),
    };
    Ok((dir, prefix))
}

async fn run_init(
    write_lock: &crate::beads::lock::WriteLock,
    dir: &Path,
    prefix: &str,
    extra: &[&str],
) -> BdResult<()> {
    let mut args = vec![
        "init",
        "-p",
        prefix,
        "--skip-hooks",
        "--skip-agents",
        "--non-interactive",
        "-q",
    ];
    args.extend_from_slice(extra);
    runner::run_bd_locked(write_lock, &args, dir).await?;
    Ok(())
}

/// `bd init` in `path` with `prefix` (or one made from the folder's
/// name). Returns the folder.
#[tauri::command]
pub async fn bd_init_project(
    path: String,
    prefix: Option<String>,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<String> {
    let (dir, prefix) = init_target(&path, prefix.as_deref())?;
    run_init(&write_lock, &dir, &prefix, &[]).await?;
    Ok(path)
}

/// Creates the sample project under `base` once and returns its
/// folder. The command lives in `commands::sample_project`, which
/// knows the app's data folder.
pub async fn create_sample_in(
    base: &Path,
    write_lock: &crate::beads::lock::WriteLock,
) -> BdResult<String> {
    let dir = base.join(SAMPLE_DIR);
    let path = dir.to_string_lossy().into_owned();
    // Written only after the import: a first attempt that stopped half
    // way starts over instead of leaving an empty sample.
    let done = dir.join(SAMPLE_DONE);
    if done.exists() {
        return Ok(path);
    }
    if dir.exists() {
        std::fs::remove_dir_all(&dir).map_err(|e| BdError::IoError {
            message: format!("clear unfinished {path}: {e}"),
        })?;
    }
    std::fs::create_dir_all(&dir).map_err(|e| BdError::IoError {
        message: format!("create {path}: {e}"),
    })?;
    // Never adopt a remote: the sample stays on this machine.
    run_init(write_lock, &dir, SAMPLE_PREFIX, &["--no-adopt"]).await?;
    let file = base.join("sample-project.jsonl");
    std::fs::write(&file, SAMPLE_ISSUES).map_err(|e| BdError::IoError {
        message: format!("write sample issues: {e}"),
    })?;
    let file_arg = file.to_string_lossy().into_owned();
    let imported = runner::run_bd_locked(write_lock, &["import", file_arg.as_str()], &dir).await;
    let _ = std::fs::remove_file(&file);
    imported?;
    std::fs::write(&done, "").map_err(|e| BdError::IoError {
        message: format!("mark {path} complete: {e}"),
    })?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prefixes_bd_accepts() {
        assert!(valid_prefix("demo"));
        assert!(valid_prefix("my-app-2"));
        assert!(!valid_prefix(""));
        assert!(!valid_prefix("2app"));
        assert!(!valid_prefix("App"));
        assert!(!valid_prefix("a_b"));
        assert!(!valid_prefix("abcdefghijklmnopq"));
    }

    #[test]
    fn prefix_from_the_folder_name() {
        assert_eq!(prefix_from_folder(Path::new("/x/My App 2")), "my-app-2");
        assert_eq!(prefix_from_folder(Path::new("/x/2024 Plans")), "plans");
        assert_eq!(prefix_from_folder(Path::new("/x/Über")), "ber");
        assert_eq!(prefix_from_folder(Path::new("/x/42")), "work");
        assert_eq!(
            prefix_from_folder(Path::new("/x/a-very-long-project-name")),
            "a-very-long-proj"
        );
    }

    #[test]
    fn init_checks_folder_and_prefix() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().to_string_lossy().into_owned();
        assert!(matches!(
            init_target("relative", None),
            Err(BdError::InvalidInput { .. })
        ));
        assert!(matches!(
            init_target(&path, Some("Bad Prefix")),
            Err(BdError::InvalidInput { .. })
        ));
        let (_, prefix) = init_target(&path, Some(" ok ")).unwrap();
        assert_eq!(prefix, "ok");
        std::fs::create_dir(tmp.path().join(".beads")).unwrap();
        assert!(matches!(
            init_target(&path, None),
            Err(BdError::InvalidInput { .. })
        ));
    }

    #[test]
    fn the_sample_parses_as_jsonl_with_an_epic() {
        let lines: Vec<serde_json::Value> = SAMPLE_ISSUES
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(lines.len(), 12);
        assert!(lines
            .iter()
            .all(|l| l["id"].as_str().is_some_and(|id| id.starts_with("demo-"))));
        assert!(lines.iter().any(|l| l["issue_type"] == "epic"));
    }
}
