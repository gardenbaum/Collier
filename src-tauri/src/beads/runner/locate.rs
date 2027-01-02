//! Where the `bd` executable is: the override, the preference, the
//! project's mise config, PATH, the login shell, mise's global tools,
//! the Windows registry PATH and well-known install locations.

use std::collections::HashMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

use serde::{Deserialize, Serialize};
use specta::Type;
use tokio::process::Command;
use tokio::time::timeout;

use crate::beads::{BdError, BdResult};

/// `AppPreferences.bd_path`, mirrored here because the runner has no
/// `AppHandle`. Set at startup and on every `save_preferences`.
static BD_PATH_PREFERENCE: std::sync::RwLock<Option<PathBuf>> = std::sync::RwLock::new(None);

/// Resolved `bd` launches. Resolution may spawn the user's login shell
/// or mise (hundreds of ms), so a hit is reused while it is still
/// valid ([`CachedLaunch::is_valid`]) and the `bd_path` preference is
/// unchanged. Misses are never cached: the "Recheck" button in the
/// `BdNotInPath` modal must pick up a `bd` installed after launch.
static CACHE: tokio::sync::Mutex<Option<Cache>> = tokio::sync::Mutex::const_new(None);

/// How long a folder's mise config lookup, and a launch that only
/// stands in for the project's own `bd` (mise could not provide it),
/// are reused. After that a new `mise.toml` or a `mise install` counts.
const RECHECK_AFTER: Duration = Duration::from_secs(60);

#[derive(Default)]
struct Cache {
    preference: Option<PathBuf>,
    /// Launch per mise config; `None` is the global lookup for folders
    /// without one.
    launches: HashMap<Option<PathBuf>, CachedLaunch>,
    /// Mise config per working directory: a file-system walk up the
    /// ancestors.
    configs: HashMap<PathBuf, (Instant, Option<PathBuf>)>,
}

struct CachedLaunch {
    launch: BdLaunch,
    /// Modification time of the mise config the launch came from: an
    /// edit may change the version or the environment.
    config_modified: Option<SystemTime>,
    /// Set when the project's own `bd` could not be used.
    expires: Option<Instant>,
}

impl CachedLaunch {
    fn is_valid(&self, config: Option<&Path>) -> bool {
        self.launch.path.is_file()
            && self.config_modified == config.and_then(modified)
            && self.expires.is_none_or(|at| Instant::now() < at)
    }
}

fn modified(path: &Path) -> Option<SystemTime> {
    std::fs::metadata(path).and_then(|m| m.modified()).ok()
}

/// How to start `bd`: the binary and, for a mise project, the
/// environment mise gives the project (its `[env]` and tool PATH), so
/// bd runs as it would in the user's terminal.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct BdLaunch {
    pub path: PathBuf,
    pub env: Vec<(String, String)>,
    pub source: BdSource,
}

/// Where a `bd` was found, or a place that was searched.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum BdSource {
    /// `COLLIER_BD_PATH`.
    Override,
    /// The `bd_path` preference.
    Preference,
    /// `mise which bd` in a project with a mise config.
    ProjectMise,
    /// Collier's own `PATH`.
    Path,
    /// The user's login shell (`command -v bd`).
    LoginShell,
    /// mise's global tools (`mise use -g`).
    Mise,
    /// The user and system PATH in the Windows registry, which a
    /// running app does not see change.
    WindowsRegistry,
    /// A documented install location.
    WellKnown,
}

/// Something that explains why `bd` was not found or why the one that
/// was found cannot be used. Each kind has its own sentence and fix in
/// the UI (`BdNotInPath`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum BdProblem {
    /// The open project's folder does not exist (moved, deleted, drive
    /// not connected), so nothing can run in it.
    ProjectMissing { path: String },
    /// `COLLIER_BD_PATH` names no file.
    OverrideMissing { path: String },
    /// The `bd_path` preference names no file.
    PreferenceMissing { path: String },
    /// The project has a mise config, but mise itself was not found.
    MiseMissing { config: String },
    /// mise refuses the project's config until the user trusts it.
    MiseNotTrusted { config: String, detail: String },
    /// The project's mise config lists beads, but that version is not
    /// installed yet.
    MiseToolNotInstalled { config: String, tool: String },
    /// The project has a mise config that does not list beads.
    MiseNoBeads { config: String },
    /// mise failed for another reason.
    MiseFailed { config: String, detail: String },
    /// A `bd` file exists but may not be executed.
    NotExecutable { path: String },
    /// A `bd` file exists but is built for another processor or system.
    WrongArchitecture { path: String },
    /// macOS stopped `bd` (Gatekeeper, quarantine flag).
    BlockedByMacos { path: String },
    /// `bd --version` did not start or failed.
    WontRun { path: String, detail: String },
    /// `bd --version` printed something that is not a version.
    VersionUnreadable { path: String, output: String },
}

/// One place the lookup tried, in order.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
pub struct BdSearchStep {
    pub source: BdSource,
    /// The path, directory or command tried.
    pub detail: String,
}

/// What the lookup tried and what it ran into.
#[derive(Debug, Default)]
pub(super) struct Trace {
    pub searched: Vec<BdSearchStep>,
    pub problems: Vec<BdProblem>,
}

impl Trace {
    fn step(&mut self, source: BdSource, detail: impl Into<String>) {
        self.searched.push(BdSearchStep {
            source,
            detail: detail.into(),
        });
    }
}

/// Apply the user's `bd_path` preference (`None`, empty or blank =
/// auto-detect). The next `bd` call re-resolves when it changed.
pub fn set_bd_path_preference(path: Option<&str>) {
    let path = path
        // Windows' "Copy as path" puts the path in quotes.
        .map(|p| p.trim().trim_matches('"').trim())
        .filter(|p| !p.is_empty())
        .map(PathBuf::from);
    *BD_PATH_PREFERENCE
        .write()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = path;
}

/// Drop every cached launch and config lookup, so a `bd` or a mise
/// config added since the last lookup is seen ("Recheck").
pub(super) async fn forget_resolutions() {
    *CACHE.lock().await = None;
}

/// Upper bound for the login-shell probe. An rc file that blocks
/// (prompts, slow network calls) must not stall every `bd` call.
#[cfg(unix)]
const SHELL_PROBE_TIMEOUT_SECS: u64 = 5;

/// Upper bound for one mise call (`which`, `env`, `ls`).
const MISE_TIMEOUT_SECS: u64 = 15;

/// Printed right before `command -v <tool>` so banners and other
/// output from the user's rc files can be told apart from the lookup
/// result.
#[cfg(unix)]
const SHELL_PROBE_MARKER: &str = "__COLLIER_BD_PATH__";

/// The mise config files mise reads in a project directory
/// (`mise.toml` and its variants, asdf's `.tool-versions`).
const MISE_CONFIG_FILES: &[&str] = &[
    "mise.local.toml",
    ".mise.local.toml",
    "mise.toml",
    ".mise.toml",
    ".config/mise.toml",
    ".config/mise/config.toml",
    "mise/config.toml",
    ".mise/config.toml",
    ".tool-versions",
];

/// Inputs to the lookup, separated from the process environment so
/// tests can simulate the sparse environment of a GUI launch without
/// mutating process-global env vars.
pub(super) struct LookupEnv {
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
    /// `APPDATA`: npm's global `bd.cmd` on Windows.
    app_data: Option<PathBuf>,
    /// Skip the login shell, mise's global tools and the registry
    /// (tests that must not depend on the machine's setup).
    hermetic: bool,
}

impl LookupEnv {
    pub(super) fn from_process() -> Self {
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
            app_data: var("APPDATA").map(PathBuf::from),
            hermetic: false,
        }
    }
}

/// The nearest mise config of a project folder, looked up the ancestors.
/// Stops before the home directory, whose `.config/mise` is mise's
/// global config, not a project's.
fn find_mise_config(cwd: &Path, home: Option<&Path>) -> Option<PathBuf> {
    cwd.ancestors()
        .take_while(|dir| home != Some(*dir))
        .find_map(|dir| {
            MISE_CONFIG_FILES
                .iter()
                .map(|name| dir.join(name))
                .find(|p| p.is_file())
        })
}

/// How to start `bd` for a call in `cwd` (`None`: no project, e.g. the
/// start screen), or `BdNotInPath` when no install can be found.
pub(crate) async fn bd_launch(cwd: Option<&Path>) -> BdResult<BdLaunch> {
    let env = LookupEnv::from_process();
    let mut guard = CACHE.lock().await;
    if guard
        .as_ref()
        .is_some_and(|c| c.preference != env.preference)
    {
        *guard = None;
    }
    let cache = guard.get_or_insert_with(|| Cache {
        preference: env.preference.clone(),
        ..Cache::default()
    });
    let config = cwd.and_then(|cwd| {
        let now = Instant::now();
        let entry = cache
            .configs
            .entry(cwd.to_path_buf())
            .or_insert_with(|| (now, find_mise_config(cwd, env.home.as_deref())));
        if now.duration_since(entry.0) > RECHECK_AFTER {
            *entry = (now, find_mise_config(cwd, env.home.as_deref()));
        }
        entry.1.clone()
    });
    if let Some(hit) = cache
        .launches
        .get(&config)
        .filter(|hit| hit.is_valid(config.as_deref()))
    {
        return Ok(hit.launch.clone());
    }
    let config_modified = config.as_deref().and_then(modified);
    let mut trace = Trace::default();
    let launch = resolve(&env, cwd, config.as_deref(), &mut trace)
        .await
        .ok_or(BdError::BdNotInPath)?;
    for problem in &trace.problems {
        log::warn!("bd lookup: {problem:?}; using {:?}", launch.path);
    }
    let stands_in = config.is_some() && !trace.problems.is_empty();
    cache.launches.insert(
        config,
        CachedLaunch {
            launch: launch.clone(),
            config_modified,
            expires: stands_in.then(|| Instant::now() + RECHECK_AFTER),
        },
    );
    Ok(launch)
}

/// Absolute path of the `bd` binary outside any project.
#[cfg(test)]
pub(super) async fn bd_binary() -> BdResult<PathBuf> {
    Ok(bd_launch(None).await?.path)
}

/// The full lookup for the diagnosis: never cached, every step and
/// problem recorded.
pub(super) async fn resolve_traced(cwd: Option<&Path>) -> (Option<BdLaunch>, Trace) {
    let env = LookupEnv::from_process();
    let config = cwd.and_then(|c| find_mise_config(c, env.home.as_deref()));
    let mut trace = Trace::default();
    let launch = resolve(&env, cwd, config.as_deref(), &mut trace).await;
    (launch, trace)
}

/// Resolve how to start `bd`.
///
/// A GUI launch does not see the user's shell PATH: macOS apps started
/// from Finder/Dock inherit launchd's `/usr/bin:/bin:/usr/sbin:/sbin`,
/// Linux desktop launchers often skip `~/.bashrc`/`~/.zshrc`, and a
/// running Windows app keeps the PATH it started with. And a terminal
/// with mise activated gives each project its own `bd`. Lookup order:
/// 1. `COLLIER_BD_PATH` override.
/// 2. The `bd_path` preference. A path that is not a file is recorded
///    and skipped, so a stale setting never blocks a working install.
/// 3. `mise which bd` where the project has a mise config, with mise's
///    environment for the project. mise itself refuses configs the user
///    has not trusted. A `bd` inside the project folder itself (e.g.
///    `node_modules/.bin`) is never run: opening a cloned project must
///    not start a program it brought along.
/// 4. Process `PATH` — complete when launched from a terminal, and on
///    Windows (`which` applies `PATHEXT`, so `bd.exe`/`bd.cmd` are found).
/// 5. The user's login shell (Unix), which applies the rc files that set
///    up PATH for Homebrew, nvm/npm, asdf, nix, custom dirs.
/// 6. mise's global tools (`mise use -g`) when mise is not activated for
///    GUI apps.
/// 7. The current user and system PATH from the Windows registry, so an
///    install made after Collier started is found without a restart.
/// 8. Well-known install locations.
async fn resolve(
    env: &LookupEnv,
    cwd: Option<&Path>,
    config: Option<&Path>,
    trace: &mut Trace,
) -> Option<BdLaunch> {
    let found = |path: PathBuf, source: BdSource| BdLaunch {
        path,
        env: Vec::new(),
        source,
    };

    if let Some(path) = env.override_path.as_ref() {
        trace.step(BdSource::Override, path.display().to_string());
        if path.is_file() {
            return Some(found(path.clone(), BdSource::Override));
        }
        trace.problems.push(BdProblem::OverrideMissing {
            path: path.display().to_string(),
        });
    }

    if let Some(preference) = env.preference.as_ref() {
        let path = match (preference.strip_prefix("~"), env.home.as_ref()) {
            (Ok(rest), Some(home)) => home.join(rest),
            _ => preference.clone(),
        };
        // The folder that holds bd is as good as bd itself.
        let path = match which::which_in("bd", Some(&path), &path) {
            Ok(inside) if path.is_dir() => inside,
            _ => path,
        };
        trace.step(BdSource::Preference, path.display().to_string());
        if path.is_file() {
            return Some(found(path, BdSource::Preference));
        }
        trace.problems.push(BdProblem::PreferenceMissing {
            path: path.display().to_string(),
        });
    }

    if let (Some(config), Some(cwd)) = (config, cwd) {
        trace.step(BdSource::ProjectMise, config.display().to_string());
        match find_mise(env).await.as_ref() {
            Some(mise) => {
                if let Some(launch) = project_mise_lookup(mise, cwd, config, trace).await {
                    return Some(launch);
                }
            }
            // A config for other tools is no reason to ask for mise
            // (and `.tool-versions` may belong to asdf).
            None if config_mentions_beads(config) => trace.problems.push(BdProblem::MiseMissing {
                config: config.display().to_string(),
            }),
            None => {}
        }
    }
    // Only worth telling when no other `bd` serves the project.
    let no_beads = trace
        .problems
        .iter()
        .position(|p| matches!(p, BdProblem::MiseNoBeads { .. }))
        .map(|at| trace.problems.remove(at));

    let launch = global_lookup(env, trace).await;
    if launch.is_none() {
        trace.problems.extend(no_beads);
    }
    launch
}

/// Steps 4 to 8 of [`resolve`]: a `bd` for every project.
async fn global_lookup(env: &LookupEnv, trace: &mut Trace) -> Option<BdLaunch> {
    let found = |path: PathBuf, source: BdSource| BdLaunch {
        path,
        env: Vec::new(),
        source,
    };
    let which_cwd = std::env::current_dir().unwrap_or_default();

    if let Some(path) = env.path.as_ref() {
        trace.step(
            BdSource::Path,
            format!("{} folders", std::env::split_paths(path).count()),
        );
        if let Some(path) = which_bd(path, &which_cwd) {
            return Some(found(path, BdSource::Path));
        }
    }

    #[cfg(unix)]
    if !env.hermetic {
        let shell = env.shell.clone().unwrap_or_else(default_shell);
        trace.step(BdSource::LoginShell, shell.display().to_string());
        if let Some(path) = login_shell_lookup(&shell, "bd")
            .await
            .filter(|p| !is_mise_shim(p))
        {
            return Some(found(path, BdSource::LoginShell));
        }
    }

    if !env.hermetic {
        if let Some(mise) = find_mise(env).await {
            trace.step(BdSource::Mise, format!("{} which bd", mise.display()));
            let dir = env.home.clone().unwrap_or_else(|| which_cwd.clone());
            if let Ok(path) = mise_which(&mise, &dir).await {
                return Some(found(path, BdSource::Mise));
            }
        }
    }

    #[cfg(windows)]
    if !env.hermetic {
        trace.step(BdSource::WindowsRegistry, "HKCU/HKLM Environment Path");
        if let Some(path) = windows_registry_path().await {
            if let Some(path) = which_bd(&path, &which_cwd) {
                return Some(found(path, BdSource::WindowsRegistry));
            }
        }
    }

    for candidate in well_known_locations(env) {
        trace.step(BdSource::WellKnown, candidate.display().to_string());
        if candidate.is_file() {
            return Some(found(candidate, BdSource::WellKnown));
        }
    }
    None
}

/// The first `bd` on `path` that is no mise shim.
fn which_bd(path: &OsString, cwd: &Path) -> Option<PathBuf> {
    which::which_in_all("bd", Some(path), cwd)
        .ok()?
        .find(|p| !is_mise_shim(p))
}

/// A shim in mise's `shims` folder runs the version the current folder
/// activates and fails everywhere else. mise itself is asked for the
/// real binary, so a shim found elsewhere is one that would fail.
fn is_mise_shim(path: &Path) -> bool {
    let mut dirs = path.ancestors().skip(1).filter_map(Path::file_name);
    dirs.next().is_some_and(|d| d == "shims") && dirs.next().is_some_and(|d| d == "mise")
}

/// `mise which bd` in the project, with mise's environment for it. A
/// failure is explained in `trace`; the lookup then goes on, since a
/// global `bd` may still serve the project.
async fn project_mise_lookup(
    mise: &Path,
    cwd: &Path,
    config: &Path,
    trace: &mut Trace,
) -> Option<BdLaunch> {
    let config_text = config.display().to_string();
    match mise_which(mise, cwd).await {
        Ok(path) => {
            let env = mise_env(mise, cwd).await.unwrap_or_default();
            Some(BdLaunch {
                path,
                env,
                source: BdSource::ProjectMise,
            })
        }
        Err(detail) => {
            let problem = if is_untrusted(&detail) {
                BdProblem::MiseNotTrusted {
                    config: config_text,
                    detail: first_error_line(&detail),
                }
            } else {
                match mise_beads_tool(mise, cwd).await {
                    Some((tool, false)) => BdProblem::MiseToolNotInstalled {
                        config: config_text,
                        tool,
                    },
                    None if !detail.trim().is_empty() && !config_mentions_beads(config) => {
                        BdProblem::MiseNoBeads {
                            config: config_text,
                        }
                    }
                    _ => BdProblem::MiseFailed {
                        config: config_text,
                        detail: first_error_line(&detail),
                    },
                }
            };
            trace.problems.push(problem);
            None
        }
    }
}

fn is_untrusted(text: &str) -> bool {
    let lower = text.to_lowercase();
    lower.contains("not trusted") || lower.contains("untrusted")
}

/// Whether a mise config names beads at all (a tool key with `beads`
/// or the `@beads/bd` npm package).
fn config_mentions_beads(config: &Path) -> bool {
    std::fs::read_to_string(config)
        .map(|text| text.contains("beads"))
        .unwrap_or(false)
}

/// The first `ERROR` line of mise's output without the `mise ERROR`
/// prefix, or the first line.
fn first_error_line(text: &str) -> String {
    let lines: Vec<&str> = text
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    let line = lines
        .iter()
        .find(|l| l.contains("ERROR") && !l.contains("Version:") && !l.contains("--verbose"))
        .or(lines.first())
        .copied()
        .unwrap_or_default();
    line.trim_start_matches("mise")
        .trim_start()
        .trim_start_matches("ERROR")
        .trim()
        .to_owned()
}

/// A short-lived helper process (mise, the login shell, `reg`): closed
/// stdin, piped output, killed when dropped, no console window on
/// Windows.
fn helper_command(program: &Path) -> Command {
    let mut cmd = Command::new(program);
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    super::hide_console(&mut cmd);
    cmd
}

/// stdout of a helper on success, its stderr (or a reason) on failure.
async fn helper_output(mut cmd: Command, secs: u64) -> Result<String, String> {
    let output = match timeout(Duration::from_secs(secs), cmd.output()).await {
        Ok(Ok(output)) => output,
        Ok(Err(e)) => return Err(e.to_string()),
        Err(_) => return Err(format!("no answer within {secs} s")),
    };
    let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
    if output.status.success() {
        Ok(stdout)
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
        Err(if stderr.trim().is_empty() {
            stdout
        } else {
            stderr
        })
    }
}

/// `mise which bd` in `dir`: the real binary of the active version.
async fn mise_which(mise: &Path, dir: &Path) -> Result<PathBuf, String> {
    let mut cmd = helper_command(mise);
    cmd.args(["which", "bd"]).current_dir(dir);
    let stdout = helper_output(cmd, MISE_TIMEOUT_SECS).await?;
    let path = PathBuf::from(stdout.lines().next().unwrap_or_default().trim());
    if path.is_absolute() && path.is_file() {
        Ok(path)
    } else {
        Err(format!("mise which printed {stdout:?}"))
    }
}

/// `mise env --json` in `dir`: the project's environment (its `[env]`
/// and the PATH with its tools), as a terminal with mise activated has
/// it.
async fn mise_env(mise: &Path, dir: &Path) -> Option<Vec<(String, String)>> {
    let mut cmd = helper_command(mise);
    cmd.args(["env", "--json"]).current_dir(dir);
    let stdout = helper_output(cmd, MISE_TIMEOUT_SECS).await.ok()?;
    parse_mise_env(&stdout)
}

fn parse_mise_env(stdout: &str) -> Option<Vec<(String, String)>> {
    let value: serde_json::Value = serde_json::from_str(stdout).ok()?;
    let mut env: Vec<(String, String)> = value
        .as_object()?
        .iter()
        .filter_map(|(k, v)| v.as_str().map(|v| (k.clone(), v.to_owned())))
        .collect();
    env.sort();
    Some(env)
}

/// The beads tool of the project's mise config and whether it is
/// installed (`mise ls --current --json`).
async fn mise_beads_tool(mise: &Path, dir: &Path) -> Option<(String, bool)> {
    let mut cmd = helper_command(mise);
    cmd.args(["ls", "--current", "--json"]).current_dir(dir);
    let stdout = helper_output(cmd, MISE_TIMEOUT_SECS).await.ok()?;
    parse_mise_ls(&stdout)
}

fn parse_mise_ls(stdout: &str) -> Option<(String, bool)> {
    let value: serde_json::Value = serde_json::from_str(stdout).ok()?;
    let (tool, versions) = value
        .as_object()?
        .iter()
        .find(|(tool, _)| tool.contains("beads") || tool.ends_with("/bd"))?;
    let installed = versions.as_array().is_some_and(|versions| {
        !versions.is_empty()
            && versions.iter().all(|v| {
                v.get("installed")
                    .and_then(serde_json::Value::as_bool)
                    .unwrap_or(false)
            })
    });
    let version = versions.as_array().and_then(|v| v.first()).and_then(|v| {
        v.get("requested_version")
            .or_else(|| v.get("version"))
            .and_then(serde_json::Value::as_str)
    });
    let name = match version {
        Some(version) => format!("{tool}@{version}"),
        None => tool.clone(),
    };
    Some((name, installed))
}

/// The mise binary: PATH, its install locations, then the login shell.
async fn find_mise(env: &LookupEnv) -> Option<PathBuf> {
    let cwd = std::env::current_dir().unwrap_or_default();
    if let Some(path) = env.path.as_ref() {
        if let Ok(found) = which::which_in("mise", Some(path), &cwd) {
            return Some(found);
        }
    }
    let exe = format!("mise{}", std::env::consts::EXE_SUFFIX);
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(home) = env.home.as_ref() {
        for rel in [
            ".local/bin",
            ".local/share/mise/bin",
            ".cargo/bin",
            ".nix-profile/bin",
            "scoop/shims",
        ] {
            dirs.push(home.join(rel));
        }
    }
    if let Some(local) = env.local_app_data.as_ref() {
        dirs.push(local.join("mise").join("bin"));
        dirs.push(local.join("Microsoft").join("WinGet").join("Links"));
        dirs.push(local.join("Programs").join("mise"));
    }
    if cfg!(unix) {
        for dir in [
            "/opt/homebrew/bin",
            "/usr/local/bin",
            "/home/linuxbrew/.linuxbrew/bin",
            "/usr/bin",
            "/run/current-system/sw/bin",
        ] {
            dirs.push(PathBuf::from(dir));
        }
    }
    if let Some(found) = dirs.into_iter().map(|d| d.join(&exe)).find(|p| p.is_file()) {
        return Some(found);
    }
    #[cfg(unix)]
    if !env.hermetic {
        let shell = env.shell.clone().unwrap_or_else(default_shell);
        return login_shell_lookup(&shell, "mise").await;
    }
    None
}

#[cfg(unix)]
fn default_shell() -> PathBuf {
    PathBuf::from(if cfg!(target_os = "macos") {
        "/bin/zsh"
    } else {
        "/bin/sh"
    })
}

/// Ask the user's interactive login shell where `tool` lives. Both flags
/// are needed, as in a terminal: zsh reads `.zshrc` only when interactive, bash reads
/// `.bash_profile` only as a login shell.
#[cfg(unix)]
async fn login_shell_lookup(shell: &Path, tool: &str) -> Option<PathBuf> {
    let mut cmd = Command::new(shell);
    cmd.args([
        "-i",
        "-l",
        "-c",
        &format!("echo {SHELL_PROBE_MARKER}; command -v {tool}"),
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

/// Extract the `command -v` result printed after `SHELL_PROBE_MARKER`.
/// Aliases and shell functions (`command -v` prints their definition,
/// not a path) are rejected.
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

/// The user and system `Path` as the registry holds them now. A
/// running process keeps the PATH it started with, so a `bd` installed
/// after Collier started (or by an installer that only changed the
/// registry) is otherwise found only after a restart.
#[cfg(windows)]
async fn windows_registry_path() -> Option<OsString> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    for key in [
        r"HKCU\Environment",
        r"HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment",
    ] {
        let mut cmd = helper_command(Path::new("reg"));
        cmd.args(["query", key, "/v", "Path"]);
        if let Ok(stdout) = helper_output(cmd, 5).await {
            if let Some(value) = parse_reg_query(&stdout) {
                let expanded = expand_windows_vars(&value, |name| std::env::var(name).ok());
                dirs.extend(std::env::split_paths(&expanded));
            }
        }
    }
    (!dirs.is_empty()).then(|| std::env::join_paths(dirs).ok())?
}

/// The value of a `reg query … /v Path` answer:
/// `    Path    REG_EXPAND_SZ    C:\a;%USERPROFILE%\b`.
#[cfg_attr(not(windows), allow(dead_code))]
fn parse_reg_query(stdout: &str) -> Option<String> {
    stdout.lines().find_map(|line| {
        let line = line.trim();
        let rest = line
            .strip_prefix("Path")
            .or_else(|| line.strip_prefix("PATH"))?;
        let rest = rest.trim_start();
        let rest = rest
            .strip_prefix("REG_EXPAND_SZ")
            .or_else(|| rest.strip_prefix("REG_SZ"))?;
        Some(rest.trim().to_owned())
    })
}

/// Expand `%NAME%` references of a `REG_EXPAND_SZ` value. Unknown names
/// stay as they are.
#[cfg_attr(not(windows), allow(dead_code))]
fn expand_windows_vars(value: &str, lookup: impl Fn(&str) -> Option<String>) -> String {
    let mut out = String::with_capacity(value.len());
    let mut rest = value;
    while let Some(start) = rest.find('%') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        match after.find('%') {
            Some(end) => {
                let name = &after[..end];
                match lookup(name) {
                    Some(v) if !name.is_empty() => out.push_str(&v),
                    _ => {
                        out.push('%');
                        out.push_str(name);
                        out.push('%');
                    }
                }
                rest = &after[end + 1..];
            }
            None => {
                out.push('%');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

/// Install locations of the documented `bd` install methods (Homebrew,
/// install scripts, `go install`, cargo/bun/nix/npm/volta, distro
/// packages, MacPorts, the Windows PowerShell installer, winget, scoop,
/// npm's `bd.cmd`). Last resort when nothing else knows about `bd`.
fn well_known_locations(env: &LookupEnv) -> Vec<PathBuf> {
    let names: &[&str] = if cfg!(windows) {
        &["bd.exe", "bd.cmd"]
    } else {
        &["bd"]
    };
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(home) = env.home.as_ref() {
        for rel in [
            ".local/bin",
            ".cargo/bin",
            ".bun/bin",
            "go/bin",
            ".nix-profile/bin",
            ".npm-global/bin",
            ".volta/bin",
            "scoop/shims",
        ] {
            dirs.push(home.join(rel));
        }
    }
    if let Some(local_app_data) = env.local_app_data.as_ref() {
        dirs.push(local_app_data.join("Programs").join("bd"));
        dirs.push(local_app_data.join("Microsoft").join("WindowsApps"));
        dirs.push(
            local_app_data
                .join("Microsoft")
                .join("WinGet")
                .join("Links"),
        );
    }
    if let Some(app_data) = env.app_data.as_ref() {
        dirs.push(app_data.join("npm"));
    }
    if cfg!(unix) {
        for dir in [
            "/opt/homebrew/bin",
            "/usr/local/bin",
            "/home/linuxbrew/.linuxbrew/bin",
            "/usr/bin",
            "/snap/bin",
            "/run/current-system/sw/bin",
            "/opt/local/bin",
        ] {
            dirs.push(PathBuf::from(dir));
        }
    }
    dirs.into_iter()
        .flat_map(|dir| names.iter().map(move |name| dir.join(name)))
        .collect()
}

#[cfg(test)]
#[path = "locate_tests.rs"]
mod tests;
