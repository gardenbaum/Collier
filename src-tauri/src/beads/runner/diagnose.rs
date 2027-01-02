//! Why `bd` cannot be used: the lookup's trace, the `bd` it found and
//! whether that one starts. The `BdNotInPath` dialog turns each
//! problem into a sentence with a fix.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use specta::Type;
use tokio::time::timeout;

use super::locate::{self, BdProblem, BdSearchStep, BdSource};
use super::{build_bd_command, parse_version_string};

/// The `bd` the lookup found.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
pub struct BdFound {
    pub path: String,
    pub source: BdSource,
    /// `major.minor.patch` when `bd --version` answered.
    pub version: Option<String>,
}

/// Everything the UI needs to explain a missing or broken `bd`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
pub struct BdDiagnosis {
    pub found: Option<BdFound>,
    pub problems: Vec<BdProblem>,
    pub searched: Vec<BdSearchStep>,
    /// `macos`, `windows` or `linux`: which install commands to offer.
    pub platform: String,
}

/// Look for `bd` again (nothing cached) for the project in `cwd` and
/// say what stands in the way.
#[tauri::command]
pub async fn diagnose_bd_cmd(cwd: Option<String>) -> BdDiagnosis {
    locate::forget_resolutions().await;
    let cwd = cwd.filter(|c| !c.trim().is_empty()).map(PathBuf::from);
    diagnose(cwd.as_deref()).await
}

async fn diagnose(cwd: Option<&Path>) -> BdDiagnosis {
    let gone = cwd.filter(|c| !c.is_dir());
    let cwd = cwd.filter(|c| c.is_dir());
    let (launch, trace) = locate::resolve_traced(cwd).await;
    let mut problems = trace.problems;
    if let Some(gone) = gone {
        problems.insert(
            0,
            BdProblem::ProjectMissing {
                path: gone.display().to_string(),
            },
        );
    }
    let found = match launch {
        Some(launch) => {
            let cwd = cwd
                .map(Path::to_path_buf)
                .or_else(|| std::env::current_dir().ok())
                .unwrap_or_default();
            let path = launch.path.display().to_string();
            let version = match probe_version(&launch, &cwd).await {
                Ok(version) => Some(version),
                Err(problem) => {
                    problems.push(problem);
                    None
                }
            };
            Some(BdFound {
                path,
                source: launch.source,
                version,
            })
        }
        None => None,
    };
    BdDiagnosis {
        found,
        problems,
        searched: trace.searched,
        platform: platform().to_owned(),
    }
}

fn platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(windows) {
        "windows"
    } else {
        "linux"
    }
}

/// Start the found `bd` with `--version` and classify what goes wrong.
async fn probe_version(launch: &locate::BdLaunch, cwd: &Path) -> Result<String, BdProblem> {
    let path = launch.path.display().to_string();
    let mut cmd = build_bd_command(launch, &["--version"], cwd);
    let child = cmd.spawn().map_err(|e| spawn_problem(&path, &e))?;
    let output = match timeout(Duration::from_secs(30), child.wait_with_output()).await {
        Ok(Ok(output)) => output,
        Ok(Err(e)) => {
            return Err(BdProblem::WontRun {
                path,
                detail: e.to_string(),
            })
        }
        Err(_) => {
            return Err(BdProblem::WontRun {
                path,
                detail: "no answer within 30 s".to_owned(),
            })
        }
    };
    let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
    if !output.status.success() {
        if killed_by_macos(&output.status) {
            return Err(BdProblem::BlockedByMacos { path });
        }
        let stderr = String::from_utf8_lossy(&output.stderr);
        let detail = if stderr.trim().is_empty() {
            format!("exit status {}", output.status)
        } else {
            stderr.trim().lines().take(3).collect::<Vec<_>>().join("\n")
        };
        return Err(BdProblem::WontRun { path, detail });
    }
    parse_version_string(&stdout)
        .map(|(a, b, c)| format!("{a}.{b}.{c}"))
        .map_err(|_| BdProblem::VersionUnreadable {
            path,
            output: stdout.trim().chars().take(200).collect(),
        })
}

/// macOS kills an unsigned or quarantined binary with SIGKILL before it
/// runs (Gatekeeper).
fn killed_by_macos(status: &std::process::ExitStatus) -> bool {
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::process::ExitStatusExt;
        status.signal() == Some(9)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = status;
        false
    }
}

/// The problem behind a failed spawn of an existing file.
fn spawn_problem(path: &str, error: &std::io::Error) -> BdProblem {
    let path = path.to_owned();
    if error.kind() == std::io::ErrorKind::PermissionDenied {
        return BdProblem::NotExecutable { path };
    }
    // ENOEXEC (8) on Unix; ERROR_BAD_EXE_FORMAT (193) and
    // ERROR_EXE_MACHINE_TYPE_MISMATCH (216) on Windows.
    let wrong_format = if cfg!(windows) {
        matches!(error.raw_os_error(), Some(193 | 216))
    } else {
        error.raw_os_error() == Some(8)
    };
    if wrong_format {
        return BdProblem::WrongArchitecture { path };
    }
    BdProblem::WontRun {
        path,
        detail: error.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_spawn_problem_permission_denied_is_not_executable() {
        let error = std::io::Error::from(std::io::ErrorKind::PermissionDenied);
        assert_eq!(
            spawn_problem("/x/bd", &error),
            BdProblem::NotExecutable {
                path: "/x/bd".to_owned()
            }
        );
    }

    #[cfg(unix)]
    #[test]
    fn test_spawn_problem_exec_format_is_wrong_architecture() {
        let error = std::io::Error::from_raw_os_error(8);
        assert_eq!(
            spawn_problem("/x/bd", &error),
            BdProblem::WrongArchitecture {
                path: "/x/bd".to_owned()
            }
        );
    }

    /// A file that is not executable is found, but the diagnosis says
    /// why it cannot be used.
    #[cfg(unix)]
    #[tokio::test]
    async fn test_probe_version_reports_non_executable_file() {
        let tmp = tempfile::TempDir::new().expect("tempdir");
        let bd = tmp.path().join("bd");
        std::fs::write(&bd, "#!/bin/sh\necho hi\n").expect("write");
        let launch = locate::BdLaunch {
            path: bd.clone(),
            env: Vec::new(),
            source: BdSource::Preference,
        };
        let problem = probe_version(&launch, tmp.path()).await.unwrap_err();
        assert_eq!(
            problem,
            BdProblem::NotExecutable {
                path: bd.display().to_string()
            }
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn test_probe_version_reads_version_and_failures() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::TempDir::new().expect("tempdir");
        let script = |name: &str, body: &str| {
            let path = tmp.path().join(name);
            std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).expect("write");
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).expect("chmod");
            locate::BdLaunch {
                path,
                env: Vec::new(),
                source: BdSource::Path,
            }
        };
        let ok = script("bd-ok", "echo 'bd version 1.5.1 (abc)'");
        assert_eq!(probe_version(&ok, tmp.path()).await, Ok("1.5.1".into()));

        let broken = script("bd-broken", "echo 'library missing' >&2; exit 3");
        assert!(matches!(
            probe_version(&broken, tmp.path()).await,
            Err(BdProblem::WontRun { detail, .. }) if detail == "library missing"
        ));

        let odd = script("bd-odd", "echo 'something else'");
        assert!(matches!(
            probe_version(&odd, tmp.path()).await,
            Err(BdProblem::VersionUnreadable { output, .. }) if output == "something else"
        ));
    }
}
