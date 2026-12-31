//! Where the `bd` executable is: the override, the preference, PATH,
//! the login shell and well-known install locations (split out of the
//! runner, Tempo-01 package 6).

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::time::Duration;

use tokio::process::Command;
use tokio::time::timeout;

use crate::beads::{BdError, BdResult};

/// `AppPreferences.bd_path`, mirrored here because the runner has no
/// `AppHandle`. Set at startup and on every `save_preferences`.
static BD_PATH_PREFERENCE: std::sync::RwLock<Option<PathBuf>> = std::sync::RwLock::new(None);

/// Last successfully resolved `bd` binary. Resolution may spawn the
/// user's login shell (hundreds of ms with a heavy zsh config), so a
/// hit is reused as long as the file still exists and the
/// `bd_path` preference it was resolved under is unchanged. Misses are
/// never cached: the "Recheck" button in the `BdNotInPath` modal must
/// pick up a `bd` installed after launch.
static BD_PATH: tokio::sync::Mutex<Option<ResolvedBd>> = tokio::sync::Mutex::const_new(None);

struct ResolvedBd {
    preference: Option<PathBuf>,
    path: PathBuf,
}

/// Apply the user's `bd_path` preference (`None`, empty or blank =
/// auto-detect). The next `bd` call re-resolves when it changed.
pub fn set_bd_path_preference(path: Option<&str>) {
    let path = path
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .map(PathBuf::from);
    *BD_PATH_PREFERENCE
        .write()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = path;
}

/// Upper bound for the login-shell probe. An rc file that blocks
/// (prompts, slow network calls) must not stall every `bd` call.
#[cfg(unix)]
const SHELL_PROBE_TIMEOUT_SECS: u64 = 5;

/// Printed right before `command -v bd` so banners and other output
/// from the user's rc files can be told apart from the lookup result.
#[cfg(unix)]
const SHELL_PROBE_MARKER: &str = "__COLLIER_BD_PATH__";

/// Inputs to `resolve_bd_path`, separated from the process environment
/// so tests can simulate the sparse environment of a GUI launch
/// without mutating process-global env vars.
struct LookupEnv {
    /// `COLLIER_BD_PATH`: explicit override, wins over everything.
    override_path: Option<PathBuf>,
    /// `AppPreferences.bd_path`; `~/` is expanded against `home`.
    preference: Option<PathBuf>,
    /// The process `PATH`.
    path: Option<OsString>,
    /// `HOME` (`USERPROFILE` on Windows).
    home: Option<PathBuf>,
    /// `SHELL`: the user's login shell (Unix only).
    #[cfg_attr(not(unix), allow(dead_code))]
    shell: Option<PathBuf>,
    /// `LOCALAPPDATA`: target of the official Windows installer.
    local_app_data: Option<PathBuf>,
}

impl LookupEnv {
    fn from_process() -> Self {
        let var = |key: &str| std::env::var_os(key).filter(|v| !v.is_empty());
        Self {
            override_path: var("COLLIER_BD_PATH").map(PathBuf::from),
            preference: BD_PATH_PREFERENCE
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .clone(),
            path: var("PATH"),
            home: var(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from),
            shell: var("SHELL").map(PathBuf::from),
            local_app_data: var("LOCALAPPDATA").map(PathBuf::from),
        }
    }
}

/// Absolute path of the `bd` binary to spawn, or `BdNotInPath` when
/// no install can be found.
pub(super) async fn bd_binary() -> BdResult<PathBuf> {
    let env = LookupEnv::from_process();
    let mut cached = BD_PATH.lock().await;
    if let Some(hit) = cached
        .as_ref()
        .filter(|c| c.preference == env.preference && c.path.is_file())
    {
        return Ok(hit.path.clone());
    }
    let path = resolve_bd_path(&env).await.ok_or(BdError::BdNotInPath)?;
    *cached = Some(ResolvedBd {
        preference: env.preference,
        path: path.clone(),
    });
    Ok(path)
}

/// Resolve the absolute path to the `bd` binary on disk.
///
/// A GUI launch does not see the user's shell PATH: macOS apps started
/// from Finder/Dock inherit launchd's `/usr/bin:/bin:/usr/sbin:/sbin`,
/// Linux desktop launchers often skip `~/.bashrc`/`~/.zshrc`. Lookup
/// order:
/// 1. `COLLIER_BD_PATH` override.
/// 2. The `bd_path` preference. A path that is not a file is logged and
///    skipped, so a stale setting never blocks a working install.
/// 3. Process `PATH` — complete when launched from a terminal, and on
///    Windows, where GUI apps inherit the user PATH (`which` applies
///    `PATHEXT`, so `bd.exe`/`bd.cmd` are found).
/// 4. The user's login shell (Unix), which applies the rc files that
///    set up PATH for Homebrew, nvm/npm, mise, asdf, nix, custom dirs.
/// 5. Well-known install locations.
async fn resolve_bd_path(env: &LookupEnv) -> Option<PathBuf> {
    if let Some(path) = env.override_path.as_ref().filter(|p| p.is_file()) {
        return Some(path.clone());
    }

    if let Some(preference) = env.preference.as_ref() {
        let path = match (preference.strip_prefix("~"), env.home.as_ref()) {
            (Ok(rest), Some(home)) => home.join(rest),
            _ => preference.clone(),
        };
        if path.is_file() {
            return Some(path);
        }
        log::warn!("bd path preference {path:?} is not a file; falling back to auto-detection");
    }

    if let Some(path) = env.path.as_ref() {
        let cwd = std::env::current_dir().unwrap_or_default();
        if let Ok(found) = which::which_in("bd", Some(path), cwd) {
            return Some(found);
        }
    }

    #[cfg(unix)]
    if let Some(found) = login_shell_lookup(env.shell.as_deref()).await {
        return Some(found);
    }

    well_known_locations(env).into_iter().find(|p| p.is_file())
}

/// Ask the user's interactive login shell where `bd` lives. Both flags
/// are needed, as in a terminal: zsh reads `.zshrc` only when
/// interactive, bash reads `.bash_profile` only as a login shell.
#[cfg(unix)]
async fn login_shell_lookup(shell: Option<&Path>) -> Option<PathBuf> {
    let default_shell = if cfg!(target_os = "macos") {
        "/bin/zsh"
    } else {
        "/bin/sh"
    };
    let mut cmd = Command::new(shell.unwrap_or(Path::new(default_shell)));
    cmd.args([
        "-i",
        "-l",
        "-c",
        &format!("echo {SHELL_PROBE_MARKER}; command -v bd"),
    ])
    .stdin(std::process::Stdio::null())
    .stdout(std::process::Stdio::piped())
    .stderr(std::process::Stdio::null())
    .kill_on_drop(true);
    // Run in a new session without a controlling terminal. Otherwise an
    // interactive shell takes over the terminal's foreground process
    // group when Collier (or `cargo test`) was started from a terminal,
    // stopping the parent with SIGTTIN/SIGTTOU.
    // SAFETY: `setsid` is async-signal-safe and touches no parent state.
    unsafe {
        cmd.pre_exec(|| {
            if libc::setsid() == -1 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let output = timeout(Duration::from_secs(SHELL_PROBE_TIMEOUT_SECS), cmd.output())
        .await
        .ok()?
        .ok()?;
    parse_shell_probe(&String::from_utf8_lossy(&output.stdout))
}

/// Extract the `command -v bd` result printed after
/// `SHELL_PROBE_MARKER`. Aliases and shell functions (`command -v`
/// prints their definition, not a path) are rejected.
#[cfg(unix)]
fn parse_shell_probe(stdout: &str) -> Option<PathBuf> {
    let (_, after_marker) = stdout.split_once(SHELL_PROBE_MARKER)?;
    let line = after_marker
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())?;
    let path = PathBuf::from(line);
    (path.is_absolute() && path.is_file()).then_some(path)
}

/// Install locations of the documented `bd` install methods (Homebrew,
/// install scripts, `go install`, cargo/bun/nix, distro packages, the
/// Windows PowerShell installer). Last resort when neither PATH nor the
/// login shell know about `bd`.
fn well_known_locations(env: &LookupEnv) -> Vec<PathBuf> {
    let exe = format!("bd{}", std::env::consts::EXE_SUFFIX);
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(home) = env.home.as_ref() {
        for rel in [
            ".local/bin",
            ".cargo/bin",
            ".bun/bin",
            "go/bin",
            ".nix-profile/bin",
        ] {
            dirs.push(home.join(rel));
        }
    }
    if let Some(local_app_data) = env.local_app_data.as_ref() {
        dirs.push(local_app_data.join("Programs").join("bd"));
    }
    if cfg!(unix) {
        for dir in [
            "/opt/homebrew/bin",
            "/usr/local/bin",
            "/home/linuxbrew/.linuxbrew/bin",
            "/usr/bin",
            "/snap/bin",
            "/run/current-system/sw/bin",
        ] {
            dirs.push(PathBuf::from(dir));
        }
    }
    dirs.into_iter().map(|dir| dir.join(&exe)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    async fn skip_if_no_bd() -> bool {
        if bd_binary().await.is_err() {
            eprintln!("SKIP: bd not found");
            true
        } else {
            false
        }
    }

    /// Regression: a Finder/Dock launch on macOS only sees launchd's
    /// PATH, and `bd` must still be found (it lives in Homebrew,
    /// `~/.local/bin`, … — never in `/usr/bin`).
    #[tokio::test]
    async fn test_resolves_bd_with_gui_launch_path() {
        if skip_if_no_bd().await {
            return;
        }
        let env = LookupEnv {
            path: Some("/usr/bin:/bin:/usr/sbin:/sbin".into()),
            ..LookupEnv::from_process()
        };
        let resolved = resolve_bd_path(&env).await.expect("bd resolved");
        assert!(
            resolved.is_absolute(),
            "expected absolute path, got {resolved:?}"
        );
        assert!(
            resolved.is_file(),
            "resolved path is not a file: {resolved:?}"
        );
    }

    #[tokio::test]
    async fn test_override_wins_over_path() {
        let tmp = TempDir::new().expect("create tempdir");
        let custom = tmp.path().join("my-bd");
        std::fs::write(&custom, "").expect("write fake bd");
        let env = LookupEnv {
            override_path: Some(custom.clone()),
            ..LookupEnv::from_process()
        };
        assert_eq!(resolve_bd_path(&env).await, Some(custom));
    }

    #[tokio::test]
    async fn test_preference_wins_and_expands_home() {
        let tmp = TempDir::new().expect("create tempdir");
        let custom = tmp.path().join("my-bd");
        std::fs::write(&custom, "").expect("write fake bd");
        let env = LookupEnv {
            override_path: None,
            preference: Some(PathBuf::from("~/my-bd")),
            home: Some(tmp.path().to_path_buf()),
            ..LookupEnv::from_process()
        };
        assert_eq!(resolve_bd_path(&env).await, Some(custom));
    }

    /// A stale preference (bd moved or uninstalled) must not block a
    /// working install that auto-detection can still find.
    #[cfg(unix)]
    #[tokio::test]
    async fn test_missing_preference_falls_back_to_auto_detection() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = TempDir::new().expect("create tempdir");
        let bin = tmp.path().join("bin");
        std::fs::create_dir(&bin).expect("create bin dir");
        let on_path = bin.join("bd");
        std::fs::write(&on_path, "").expect("write fake bd");
        std::fs::set_permissions(&on_path, std::fs::Permissions::from_mode(0o755))
            .expect("chmod fake bd");
        let env = LookupEnv {
            override_path: None,
            preference: Some(tmp.path().join("gone/bd")),
            path: Some(bin.into_os_string()),
            ..LookupEnv::from_process()
        };
        assert_eq!(resolve_bd_path(&env).await, Some(on_path));
    }

    #[cfg(unix)]
    #[test]
    fn test_parse_shell_probe_skips_rc_file_noise() {
        let tmp = TempDir::new().expect("create tempdir");
        let bd = tmp.path().join("bd");
        std::fs::write(&bd, "").expect("write fake bd");
        let stdout = format!(
            "Welcome back!\n/usr/bin/true\n{SHELL_PROBE_MARKER}\n{}\n",
            bd.display()
        );
        assert_eq!(parse_shell_probe(&stdout), Some(bd));
    }

    #[cfg(unix)]
    #[test]
    fn test_parse_shell_probe_rejects_alias_and_missing() {
        let alias = format!("{SHELL_PROBE_MARKER}\nalias bd='bd --sandbox'\n");
        assert_eq!(parse_shell_probe(&alias), None);
        let missing = format!("{SHELL_PROBE_MARKER}\n");
        assert_eq!(parse_shell_probe(&missing), None);
        assert_eq!(parse_shell_probe("/usr/bin/true\n"), None);
    }
}
