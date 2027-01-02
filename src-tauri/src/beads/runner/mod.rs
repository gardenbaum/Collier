//! bd CLI runner.
//!
//! Spawns the `bd` binary as a child process, applies a 10s timeout,
//! and returns the parsed output. JSON envelopes (with `schema_version`)
//! and legacy JSON (bare object/array) both land in `BdOutput::Json`;
//! everything else in `BdOutput::Text`. All errors map to a variant of
//! `BdError` so the frontend can branch on the error type rather than
//! parsing free-form strings.

use super::read_share;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::time::Duration;

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use specta::Type;
use tokio::process::Command;
use tokio::time::timeout;

use crate::beads::{envelope, BdError, BdResult};

mod commands;
mod diagnose;
mod locate;

pub use commands::*;
pub use diagnose::*;
#[cfg(test)]
use locate::bd_binary;
use locate::{bd_launch, BdLaunch};
pub use locate::{set_bd_path_preference, BdProblem, BdSearchStep, BdSource};

/// Start a helper or `bd` without a console window: a GUI app on
/// Windows that spawns a console program otherwise flashes a terminal
/// window for every call.
pub(crate) fn hide_console(cmd: &mut Command) {
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    let _ = cmd;
}

/// Hard ceiling on every `bd` invocation. Chosen to be large enough
/// for cold `bd list` on a large repo, small enough that a hung CLI
/// fails fast in the UI.
/// `bd list --json` on a fresh fixture pays the Dolt cold-start
/// cost (~10-30s on a fresh CI runner); 10s was too tight and
/// surfaced as a flaky E2E smoke test (see t_f449df3e in the kanban
/// board). 120s is the wdio-side session-creation budget divided
/// by 5 -- the bd subprocess is owned by the Tauri command, not
/// the test runner, so a generous ceiling here is cheap.
const BD_TIMEOUT_SECS: u64 = 120;

/// Output of a `bd` invocation. The JSON variant covers both the
/// `{ schema_version, data }` envelope (default for `bd >= 1.0.5`
/// with `BD_JSON_ENVELOPE=1`) and bare legacy JSON (pre-envelope CLI
/// behavior). The Text variant is the fallback for human-readable
/// commands like `bd --version`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum BdOutput {
    Json { value: Value },
    Text { value: String },
}

/// Build the `tokio::process::Command` for a `bd` invocation with the
/// canonical env (envelope mode, piped stdout/stderr). stdin is
/// `/dev/null`: no bd call the app makes reads input, and a closed
/// stdin means a prompt fails at once instead of waiting for the
/// deadline. `kill_on_drop(true)` ensures that if the runner hits the
/// 10s timeout, the child is reaped instead of leaking as a zombie
/// — critical for the test suite (a hanging `sleep 999` would keep
/// the test binary alive past the timeout) and for production
/// (a stuck `bd` must not outlive the UI call that started it).
fn build_bd_command(launch: &BdLaunch, args: &[&str], cwd: &Path) -> Command {
    // `launch.path` is the absolute path from `bd_launch`: the GUI
    // process PATH is too sparse for a bare `Command::new("bd")`. A
    // mise project brings its own environment (its `[env]`, the PATH
    // with its tools), applied first so the canonical values win.
    let bd = launch.path.as_path();
    let mut cmd = Command::new(bd);
    let mut inherited_path = std::env::var_os("PATH");
    for (key, value) in &launch.env {
        if key.eq_ignore_ascii_case("PATH") {
            inherited_path = Some(value.into());
        } else {
            cmd.env(key, value);
        }
    }
    hide_console(&mut cmd);
    cmd.args(args)
        .current_dir(cwd)
        .env("BD_JSON_ENVELOPE", "1")
        .env("PATH", child_path(bd, inherited_path))
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    // Suppress the inherited RUST_LOG noise in the child; `bd` is a
    // Go binary, so this is a no-op there but keeps the contract
    // explicit for any future Rust-based subcommand.
    cmd.env_remove("RUST_LOG");
    cmd
}

/// The `bd` command for a long-lived child (`bd serve`): the resolved
/// binary, the canonical env, `kill_on_drop`. The caller sets up its
/// pipes.
pub async fn long_lived_bd_command(args: &[&str], cwd: &Path) -> BdResult<Command> {
    let launch = bd_launch(Some(cwd)).await?;
    Ok(build_bd_command(&launch, args, cwd))
}

/// Trimmed stdout of a short helper tool (`git`, `gh`), or `None` when
/// it fails, prints nothing or takes longer than five seconds.
pub async fn tool_stdout(tool: PathBuf, args: &[&str], cwd: Option<&Path>) -> Option<String> {
    let mut command = Command::new(tool);
    command
        .args(args)
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true);
    hide_console(&mut command);
    if let Some(cwd) = cwd {
        command.current_dir(cwd);
    }
    let output = timeout(Duration::from_secs(5), command.output())
        .await
        .ok()?
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8(output.stdout).ok()?.trim().to_owned();
    (!text.is_empty()).then_some(text)
}

/// Find another CLI `bd` works with (`dolt`, `git`) on the same PATH
/// the `bd` child gets, so a GUI launch finds Homebrew installs too.
pub(crate) async fn find_tool(name: &str) -> Option<PathBuf> {
    let bd = bd_launch(None)
        .await
        .map(|l| l.path)
        .unwrap_or_else(|_| PathBuf::from("bd"));
    let path = child_path(&bd, std::env::var_os("PATH"));
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("/"));
    which::which_in(name, Some(path), cwd).ok()
}

/// `PATH` for the `bd` child. Dolt remotes on git hosts make bd run
/// `git`, and server-mode push/pull may run the `dolt` CLI; a GUI
/// launch (macOS Finder, a desktop launcher) inherits a PATH without
/// Homebrew or `~/.local/bin`, so those would not be found. Append
/// bd's own directory and the usual install locations to whatever
/// PATH Collier has, keeping its order and dropping duplicates.
fn child_path(bd: &Path, inherited: Option<OsString>) -> OsString {
    let mut dirs: Vec<PathBuf> = inherited
        .as_deref()
        .map(|p| std::env::split_paths(p).collect())
        .unwrap_or_default();
    let mut extra: Vec<PathBuf> = Vec::new();
    if let Some(parent) = bd.parent() {
        extra.push(parent.to_path_buf());
    }
    if cfg!(unix) {
        let home = std::env::var_os("HOME").map(PathBuf::from);
        if let Some(home) = home {
            extra.push(home.join(".local/bin"));
            extra.push(home.join(".nix-profile/bin"));
        }
        for dir in [
            "/opt/homebrew/bin",
            "/usr/local/bin",
            "/home/linuxbrew/.linuxbrew/bin",
            "/usr/bin",
            "/bin",
            "/snap/bin",
            "/run/current-system/sw/bin",
        ] {
            extra.push(PathBuf::from(dir));
        }
    }
    for dir in extra {
        if !dirs.contains(&dir) {
            dirs.push(dir);
        }
    }
    std::env::join_paths(dirs).unwrap_or_else(|_| inherited.unwrap_or_default())
}

/// Run a fully-built `Command` under one `timeout_secs` deadline, then
/// classify the result. Exposed `pub(crate)` so the timeout tests can
/// drive shell children through the same wrapper as real `bd` calls.
///
/// The deadline covers the child's whole lifetime: draining stdout
/// and stderr (concurrently, so a child that fills one pipe before
/// writing the other never deadlocks) and waiting for its exit
/// (Collier-s8j). There is no stdin to write: every caller gives the
/// child a closed stdin, so nothing can block before the deadline
/// starts. When the deadline passes, or the caller drops the future
/// (an explicit cancel), the child is killed: callers build their
/// commands with `kill_on_drop(true)`, and the kill below makes the
/// timeout path independent of that.
pub(crate) async fn spawn_and_collect(cmd: &mut Command, timeout_secs: u64) -> BdResult<BdOutput> {
    spawn_and_collect_measured(cmd, timeout_secs).await.0
}

/// [`spawn_and_collect`], plus the bytes the child wrote to stdout and
/// stderr (for the diagnostics; 0 when it never finished).
async fn spawn_and_collect_measured(
    cmd: &mut Command,
    timeout_secs: u64,
) -> (BdResult<BdOutput>, usize) {
    let mut bytes = 0;
    let result = collect(cmd, timeout_secs, &mut bytes).await;
    (result, bytes)
}

async fn collect(cmd: &mut Command, timeout_secs: u64, bytes: &mut usize) -> BdResult<BdOutput> {
    let cwd = cmd.as_std().get_current_dir().map(Path::to_path_buf);
    let child = cmd.spawn().map_err(|e| {
        // A missing working directory fails with the same errno as a
        // missing binary, but installing bd would not help.
        if let Some(cwd) = cwd.filter(|c| !c.is_dir()) {
            return BdError::NotARepo {
                path: cwd.display().to_string(),
            };
        }
        // `NotFound` is the OS-level errno when the binary is missing
        // from PATH entirely. Surface this as `BdNotInPath` (a dedicated
        // tuple variant in `BdError`) so the frontend can show the
        // "install beads" recovery modal instead of a generic
        // "failed to spawn bd" message. `BdError::NotFound` is a struct
        // variant with an `id` field for issue-not-found errors --
        // semantically wrong here, hence the dedicated variant.
        if e.kind() == std::io::ErrorKind::NotFound {
            BdError::BdNotInPath
        } else {
            BdError::IoError {
                message: format!("failed to spawn bd: {e}"),
            }
        }
    })?;
    let pid = child.id();

    let output = match timeout(Duration::from_secs(timeout_secs), child.wait_with_output()).await {
        Ok(Ok(output)) => output,
        Ok(Err(e)) => {
            return Err(BdError::IoError {
                message: format!("failed to wait for bd: {e}"),
            });
        }
        Err(_) => {
            // The timed-out future owned the child and dropped it,
            // which kills it when `kill_on_drop` is set. Kill by pid
            // as well so a command built without it can't outlive
            // the call either.
            kill_pid(pid);
            return Err(BdError::Timeout {
                seconds: timeout_secs,
            });
        }
    };

    *bytes = output.stdout.len() + output.stderr.len();
    let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();

    if !output.status.success() {
        let code = output.status.code().unwrap_or(-1);
        // With `--json`, some bd commands (`bd swarm status`, `bd dep
        // tree`, …) report a failure only as `{ "data": { "error": "…" } }`
        // on stdout and leave stderr empty. Surface that reason in
        // `stderr`, where every error renderer looks for the CLI's message.
        let stderr = if stderr.trim().is_empty() {
            json_error_message(&stdout).unwrap_or(stderr)
        } else {
            stderr
        };
        // bd 1.5's schema gate: a JSON object on stderr, or on stdout
        // inside the envelope Collier asks for.
        if let Some(gate) = crate::beads::migrate::gate_from_output(&stderr, &stdout) {
            return Err(BdError::SchemaGated { gate });
        }
        return Err(BdError::NonZeroExit {
            code,
            stdout,
            stderr,
        });
    }

    // Try JSON first; any failure means `bd` returned human-readable
    // text (e.g. `bd version 1.0.5 (Homebrew)`).
    match serde_json::from_str::<Value>(&stdout) {
        Ok(value) => Ok(BdOutput::Json { value }),
        Err(_) => Ok(BdOutput::Text { value: stdout }),
    }
}

/// Best-effort kill of a child that outlived its deadline. A pid the
/// OS already reaped is ignored.
fn kill_pid(pid: Option<u32>) {
    let Some(pid) = pid else { return };
    #[cfg(unix)]
    {
        let _ = std::process::Command::new("kill")
            .args(["-KILL", &pid.to_string()])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
    }
    #[cfg(windows)]
    {
        let _ = std::process::Command::new("taskkill")
            .args(["/F", "/PID", &pid.to_string()])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
    }
}

/// The `error` message of a bd `--json` failure on stdout, enveloped
/// (`{ "data": { "error": … } }`) or bare (`{ "error": … }`).
fn json_error_message(stdout: &str) -> Option<String> {
    let value = serde_json::from_str::<Value>(stdout).ok()?;
    let error = value.get("data").unwrap_or(&value).get("error")?;
    error.as_str().map(str::to_owned)
}

/// Spawn `bd <args>` in `cwd` with the standard timeout and return
/// the parsed output. Fails fast with `BdError::BdNotInPath` when no
/// `bd` install can be found, so the frontend can show a clear
/// "install beads" error.
///
/// Read-only commands share one process with identical reads of the
/// same workspace generation already in flight and run in a bounded
/// pool (`read_share`, C02). Every other command bumps the
/// workspace's generation before and after it runs, so no read that
/// started before it is handed to a caller that asked after it.
pub async fn run_bd(args: &[&str], cwd: &Path) -> BdResult<BdOutput> {
    run_bd_with_priority(args, cwd, read_share::Priority::Interactive).await
}

/// [`run_bd`] for the watcher and the server poll: reads run in the
/// background pool, so they never take a view's slot.
pub async fn run_bd_background(args: &[&str], cwd: &Path) -> BdResult<BdOutput> {
    run_bd_with_priority(args, cwd, read_share::Priority::Background).await
}

async fn run_bd_with_priority(
    args: &[&str],
    cwd: &Path,
    priority: read_share::Priority,
) -> BdResult<BdOutput> {
    if !is_read_only_command(args) && !is_hash_probe(args) {
        read_share::bump_generation(cwd);
        let result = run_bd_unshared(args, cwd).await;
        read_share::bump_generation(cwd);
        return result;
    }
    let owned: Vec<String> = args.iter().map(|a| (*a).to_owned()).collect();
    let dir = cwd.to_path_buf();
    read_share::shared_read(cwd, args, priority, move || async move {
        let refs: Vec<&str> = owned.iter().map(String::as_str).collect();
        run_bd_unshared(&refs, &dir).await
    })
    .await
}

/// Spawn exactly one bd process for `args`, never shared (raw
/// commands, writes).
async fn run_bd_unshared(args: &[&str], cwd: &Path) -> BdResult<BdOutput> {
    let launch = bd_launch(Some(cwd)).await?;
    let mut cmd = build_bd_command(&launch, args, cwd);
    let result = timed(args, spawn_and_collect_measured(&mut cmd, BD_TIMEOUT_SECS)).await;
    match result {
        Err(BdError::NonZeroExit {
            code,
            stdout,
            stderr,
        }) if stderr.contains(CIRCUIT_OPEN) => {
            let mut status = build_bd_command(&launch, &["dolt", "status"], cwd);
            let cause = match spawn_and_collect(&mut status, 15).await {
                Ok(BdOutput::Text { value }) => unreachable_cause(&value),
                _ => None,
            };
            Err(BdError::NonZeroExit {
                code,
                stdout,
                stderr: match cause {
                    Some(cause) => format!("{}\n{cause}", stderr.trim_end()),
                    None => stderr,
                },
            })
        }
        other => other,
    }
}

/// After a few failed connections to a Dolt server, bd stops trying for
/// some seconds and answers only this, without host or cause.
const CIRCUIT_OPEN: &str = "circuit breaker is open";

/// The cause `bd dolt status` gives for a server it cannot reach, in
/// the words bd uses when the connection itself fails.
fn unreachable_cause(status: &str) -> Option<String> {
    let field = |name: &str| {
        status
            .lines()
            .find_map(|line| line.trim().strip_prefix(name))
            .map(str::trim)
            .filter(|value| !value.is_empty())
    };
    Some(format!(
        "Dolt server unreachable at {}:{}: {}",
        field("Host:")?,
        field("Port:")?,
        field("Error:")?
    ))
}

/// Await a bd call and record its duration and outcome for the
/// diagnostics window (`stats`).
async fn timed<F>(args: &[&str], call: F) -> BdResult<BdOutput>
where
    F: std::future::Future<Output = (BdResult<BdOutput>, usize)>,
{
    let started = std::time::Instant::now();
    let running = super::stats::begin_call();
    let (result, bytes) = call.await;
    drop(running);
    super::stats::record_call(args, started.elapsed(), result.is_ok(), bytes);
    result
}

/// Timeout for bd calls that move data over the network (`bd sync`,
/// `bd dolt pull/push`, `bd bootstrap`): cloning a large database from
/// a remote takes minutes, not the two of [`BD_TIMEOUT_SECS`].
pub(crate) const BD_NETWORK_TIMEOUT_SECS: u64 = 900;

/// [`run_bd`] with the longer [`BD_NETWORK_TIMEOUT_SECS`].
/// Never shared: sync moves data, so it also bumps the generation.
pub async fn run_bd_network(args: &[&str], cwd: &Path) -> BdResult<BdOutput> {
    run_bd_network_with_env(args, cwd, &[]).await
}

/// [`run_bd_network`] with extra environment variables for the child
/// only, e.g. a `GITHUB_TOKEN` borrowed from the GitHub CLI. Values
/// never reach the log: only the args are recorded.
pub async fn run_bd_network_with_env(
    args: &[&str],
    cwd: &Path,
    env: &[(&str, &str)],
) -> BdResult<BdOutput> {
    let launch = bd_launch(Some(cwd)).await?;
    let mut cmd = build_bd_command(&launch, args, cwd);
    for (key, value) in env {
        cmd.env(key, value);
    }
    read_share::bump_generation(cwd);
    let result = timed(
        args,
        spawn_and_collect_measured(&mut cmd, BD_NETWORK_TIMEOUT_SECS),
    )
    .await;
    read_share::bump_generation(cwd);
    result
}

/// Run `bd <args>` in `cwd` and return the raw JSON value. `Text`
/// output is a `ParseError`: every caller appends `--json`, so plain
/// text means the CLI contract broke.
pub async fn run_bd_json(args: &[&str], cwd: &Path) -> BdResult<Value> {
    match run_bd(args, cwd).await? {
        BdOutput::Json { value } => Ok(value),
        BdOutput::Text { value } => Err(BdError::ParseError {
            message: format!("expected JSON envelope, got text: {value}"),
        }),
    }
}

/// Run `bd <args>` in `cwd`, classify the output as a JSON envelope,
/// and deserialise its `data` field into `T` (`envelope::extract`).
/// `Text` output is a `ParseError`: every caller appends `--json` and
/// expects an envelope, so anything else is CLI drift we want to
/// surface loudly. Issue lists go through the Beads adapter
/// (`crate::beads::adapter`).
pub async fn run_bd_envelope<T>(args: &[&str], cwd: &Path) -> BdResult<T>
where
    T: serde::de::DeserializeOwned,
{
    match run_bd(args, cwd).await? {
        BdOutput::Json { value } => envelope::extract(value),
        BdOutput::Text { value } => Err(BdError::ParseError {
            message: format!("expected JSON envelope, got text: {value}"),
        }),
    }
}

/// Parse the `bd --version` output. Real output is e.g.
/// `bd version 1.0.5 (Homebrew)` — we only care about the first three
/// numeric components. Anchored regex: any trailing suffix (build
/// metadata, distro tag) is ignored.
pub async fn check_bd_version() -> BdResult<(u32, u32, u32)> {
    check_bd_version_in(None).await
}

/// [`check_bd_version`] with the `bd` the project in `cwd` uses (mise
/// may bring its own); `None` outside a project.
pub async fn check_bd_version_in(cwd: Option<&Path>) -> BdResult<(u32, u32, u32)> {
    let cwd = match cwd {
        Some(cwd) => cwd.to_path_buf(),
        None => std::env::current_dir().map_err(|e| BdError::IoError {
            message: format!("could not resolve cwd for `bd --version`: {e}"),
        })?,
    };
    let output = run_bd(&["--version"], &cwd).await?;
    let stdout = match output {
        BdOutput::Text { value } => value,
        BdOutput::Json { value } => value.to_string(),
    };
    parse_version_string(&stdout)
}

fn parse_version_string(s: &str) -> BdResult<(u32, u32, u32)> {
    let re = Regex::new(r"^bd version (\d+)\.(\d+)\.(\d+)").expect("static regex is valid");
    let caps = re.captures(s.trim()).ok_or_else(|| BdError::ParseError {
        message: format!("could not parse version from {s:?}"),
    })?;
    let major = caps[1].parse::<u32>().map_err(|e| BdError::ParseError {
        message: format!("major version is not u32: {e}"),
    })?;
    let minor = caps[2].parse::<u32>().map_err(|e| BdError::ParseError {
        message: format!("minor version is not u32: {e}"),
    })?;
    let patch = caps[3].parse::<u32>().map_err(|e| BdError::ParseError {
        message: format!("patch version is not u32: {e}"),
    })?;
    Ok((major, minor, patch))
}

/// Run `bd list --limit 1 --json` in `cwd` and return the
/// `schema_version` field from the JSON envelope. Legacy output
/// (no envelope) is reported as `BdError::SchemaMismatch` so the
/// frontend can prompt the user to upgrade `bd` rather than silently
/// treating it as compatible.
pub async fn check_schema_version(cwd: &Path) -> BdResult<u32> {
    let output = run_bd(&["list", "--limit", "1", "--json"], cwd).await?;
    let value = match output {
        BdOutput::Json { value } => value,
        BdOutput::Text { value } => {
            return Err(BdError::SchemaMismatch {
                message: format!("expected JSON envelope, got text: {value}"),
            });
        }
    };
    let schema_version = value
        .get("schema_version")
        .and_then(Value::as_u64)
        .ok_or_else(|| BdError::SchemaMismatch {
            message: format!("no schema_version field in envelope: {value}"),
        })?;
    u32::try_from(schema_version).map_err(|e| BdError::SchemaMismatch {
        message: format!("schema_version {schema_version} out of u32 range: {e}"),
    })
}

// ============================================================================
// Locked runner
// ============================================================================

/// Run `bd <args>` in `cwd` while holding the per-repo write lock.
///
/// Acquires `write_lock`'s per-repo mutex (default 2s timeout) before
/// invoking `bd`; the guard is held for the duration of the call and
/// released on Drop. Two concurrent `bd` writes to the same repo
/// therefore serialize, while writes to *different* repos never block
/// each other.
///
/// All `bd_*` mutation commands route through this helper. The
/// previous `try_write_lock_cmd` IPC acquired the lock and immediately
/// released it on IPC return, so it provided no actual concurrency
/// control — see `beads::lock` for the move-lock-into-command fix.
pub async fn run_bd_locked(
    write_lock: &crate::beads::lock::WriteLock,
    args: &[&str],
    cwd: &Path,
) -> BdResult<BdOutput> {
    // Rows from the start cache went out for this workspace: the
    // write waits for the read that confirms them (Tempo-01 package 4).
    crate::beads::start_cache::until_confirmed(cwd, crate::beads::start_cache::CONFIRM_TIMEOUT)
        .await;
    let _guard = write_lock
        .try_acquire_write(cwd, crate::beads::lock::DEFAULT_WRITE_LOCK_TIMEOUT)
        .await?;
    match run_bd(args, cwd).await {
        // The child ran (and was killed, or vanished) without an
        // answer: it may have committed (C06).
        Err(BdError::Timeout { .. }) => Err(unclear(cwd, "timeout")),
        Err(BdError::IoError { message }) if message.starts_with("failed to wait") => {
            Err(unclear(cwd, "timeout"))
        }
        other => other,
    }
}

fn unclear(cwd: &Path, reason: &str) -> BdError {
    BdError::WriteUnclear {
        repo_path: cwd.to_string_lossy().into_owned(),
        reason: reason.to_owned(),
    }
}

/// The parsed answer of a write that bd reported as successful. An
/// answer that doesn't parse leaves the outcome unknown: the write
/// exited 0, so it most likely committed, but Collier can't show what
/// it wrote (C06).
pub fn settle_write<T>(cwd: &Path, parsed: BdResult<T>) -> BdResult<T> {
    match parsed {
        Err(BdError::ParseError { message }) => {
            log::warn!("bd write answered with an unreadable result: {message}");
            Err(unclear(cwd, "invalid_response"))
        }
        other => other,
    }
}

/// Write an executable shell script for a test. A child process writes
/// it: if this process held the file open for writing while another test
/// forks, starting the script would fail with ETXTBSY ("text file busy").
#[cfg(all(test, unix))]
fn write_test_script(path: &Path, body: &str) {
    let status = std::process::Command::new("/bin/sh")
        .args([
            "-c",
            r#"mkdir -p "$(dirname "$1")" && printf '#!/bin/sh\n%s\n' "$2" > "$1" && chmod 755 "$1""#,
            "sh",
        ])
        .arg(path)
        .arg(body)
        .status()
        .expect("run sh");
    assert!(status.success(), "could not write {path:?}");
}

#[cfg(test)]
mod tests {
    use super::commands::{is_hash_probe, is_read_only_command};
    use super::*;

    #[test]
    fn an_unreadable_write_answer_is_unclear_not_a_failure() {
        let cwd = Path::new("/repo");
        let parsed: BdResult<u8> = Err(BdError::ParseError {
            message: "missing data".into(),
        });
        assert_eq!(
            settle_write(cwd, parsed),
            Err(BdError::WriteUnclear {
                repo_path: "/repo".into(),
                reason: "invalid_response".into(),
            })
        );
        assert_eq!(settle_write(cwd, Ok(1u8)), Ok(1));
        let rejected: BdResult<u8> = Err(BdError::NotFound { id: "x".into() });
        assert_eq!(settle_write(cwd, rejected.clone()), rejected);
    }

    #[test]
    fn only_the_hash_probe_counts_as_a_read_only_sql() {
        assert!(is_hash_probe(&[
            "sql",
            "--json",
            "SELECT DOLT_HASHOF_TABLE('issues') AS h0"
        ]));
        assert!(!is_hash_probe(&["sql", "--json", "DELETE FROM issues"]));
        assert!(!is_hash_probe(&[
            "sql",
            "SELECT DOLT_HASHOF_TABLE('issues')"
        ]));
    }

    #[test]
    fn raw_reads_skip_the_write_lock_and_writes_take_it() {
        for read in [
            vec!["list", "--json"],
            vec!["show", "c-1"],
            vec!["--json", "ready"],
            vec!["dep", "tree", "c-1"],
            vec!["comments", "c-1"],
            vec!["--version"],
            // Work-01: the detail's `bd lint` must not mark the snapshot stale.
            vec!["lint", "c-1", "--json"],
            vec!["provenance", "log", "c-1", "--json"],
            vec!["--readonly", "vc", "status"],
            vec!["--readonly", "dolt", "remote", "list", "--json"],
            vec!["--readonly", "diff", "HEAD", "WORKING", "--json"],
            vec!["state", "list", "c-1"],
            vec!["events", "tail"],
            vec!["repo", "list", "--json"],
            vec!["remote", "list", "--json"],
            vec!["remote", "status", "team", "--check", "--json"],
        ] {
            assert!(is_read_only_command(&read), "{read:?}");
        }
        for write in [
            vec!["create", "x"],
            vec!["update", "c-1", "--status", "closed"],
            vec!["comment", "c-1", "hi"],
            vec!["comments", "add", "c-1", "hi"],
            vec!["dep", "add", "c-1", "c-2"],
            vec!["gate", "resolve", "g-1"],
            vec!["config", "set", "k", "v"],
            vec!["dolt", "push"],
            vec!["dolt", "remote", "list"],
            vec!["--db", "/x", "list"],
            vec!["provenance", "record", "--issue", "c-1"],
            vec!["vc", "commit"],
            vec!["formula", "pour", "f"],
            vec!["backup", "create"],
            vec!["repo", "sync", "--json"],
            vec!["remote", "login", "team", "--with-token"],
        ] {
            assert!(!is_read_only_command(&write), "{write:?}");
        }
    }
    use std::path::PathBuf;
    use std::process::Command as StdCommand;

    #[test]
    fn child_path_keeps_inherited_order_and_adds_bd_dir() {
        let inherited = std::env::join_paths(["/custom/bin", "/usr/bin"]).expect("join");
        let joined = child_path(Path::new("/opt/bd/bin/bd"), Some(inherited));
        let dirs: Vec<PathBuf> = std::env::split_paths(&joined).collect();
        assert_eq!(dirs[0], PathBuf::from("/custom/bin"));
        assert_eq!(dirs[1], PathBuf::from("/usr/bin"));
        assert_eq!(dirs[2], PathBuf::from("/opt/bd/bin"));
        assert_eq!(
            dirs.iter().filter(|d| *d == Path::new("/usr/bin")).count(),
            1,
            "no duplicates"
        );
        if cfg!(unix) {
            assert!(dirs.contains(&PathBuf::from("/opt/homebrew/bin")));
        }
    }
    use std::time::Instant;
    use tempfile::TempDir;

    /// Skip a test if the runner cannot find any `bd` install. Lets
    /// the test suite stay green on machines (e.g. CI) that don't have
    /// the CLI installed. Uses the runner's own resolution, so the
    /// real-`bd` tests also run under a sparse GUI-launch PATH.
    async fn skip_if_no_bd() -> bool {
        if bd_binary().await.is_err() {
            eprintln!("SKIP: bd not found");
            true
        } else {
            false
        }
    }

    /// Initialize a git repo + beads workspace in a fresh temp dir.
    /// `bd init` is non-interactive in this version (we pipe `y\n`
    /// just in case a future version starts prompting).
    async fn init_bd_workspace(tmp: &TempDir) {
        let cwd = tmp.path();
        StdCommand::new("git")
            .args(["init", "-q"])
            .current_dir(cwd)
            .output()
            .expect("git init");
        // Hermetic: never clone a cloud session's sync remote
        // (BD_SYNC_REMOTE) into the throwaway test workspace.
        let status = StdCommand::new(bd_binary().await.expect("bd resolvable"))
            .args(["init", "--quiet"])
            .current_dir(cwd)
            .env_remove("BD_SYNC_REMOTE")
            .status()
            .expect("bd init");
        assert!(status.success(), "bd init failed: {status}");
    }

    #[tokio::test]
    async fn test_run_bd_with_version() {
        if skip_if_no_bd().await {
            return;
        }
        let cwd = std::env::current_dir().unwrap();
        let output = run_bd(&["--version"], &cwd).await.expect("bd --version");
        // `bd --version` is human-readable text, not JSON.
        let stdout = match output {
            BdOutput::Text { value } => value,
            BdOutput::Json { value } => panic!("expected text output, got JSON {value}"),
        };
        assert!(
            stdout.starts_with("bd version "),
            "expected `bd version ...` prefix, got {stdout:?}"
        );
    }

    #[tokio::test]
    async fn test_timeout() {
        // `sleep 999` simulates a hung CLI. We use the internal
        // `spawn_and_collect` helper so the test exercises the same
        // timeout machinery as production `bd` calls. Budget is 2s
        // timeout + 1.5s slack = elapsed well under the 10.5s
        // production budget. `kill_on_drop(true)` is required here:
        // without it, the orphan `sleep` process would keep the
        // tokio runtime's process driver alive past test exit and
        // hang `cargo test` indefinitely.
        let mut cmd = Command::new("sleep");
        cmd.arg("999").kill_on_drop(true);
        let started = Instant::now();
        let result = spawn_and_collect(&mut cmd, 2).await;
        let elapsed = started.elapsed();
        assert!(
            matches!(result, Err(BdError::Timeout { seconds: 2 })),
            "expected Timeout {{ seconds: 2 }}, got {result:?}"
        );
        assert!(
            elapsed < Duration::from_millis(3500),
            "timeout fired late after {elapsed:?}"
        );
    }

    /// `bd swarm status nope --json` / `bd dep tree nope --json` (bd
    /// 1.3.4, envelope mode) exit 1 with the reason only on stdout.
    #[cfg(unix)]
    #[tokio::test]
    async fn test_non_zero_exit_surfaces_stdout_json_error() {
        let mut cmd = Command::new("sh");
        cmd.args([
            "-c",
            r#"printf '{"data":{"error":"issue nope not found"},"schema_version":1}'; exit 1"#,
        ]);
        cmd.stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());
        match spawn_and_collect(&mut cmd, 5).await {
            Err(BdError::NonZeroExit { code, stderr, .. }) => {
                assert_eq!(code, 1);
                assert_eq!(stderr, "issue nope not found");
            }
            other => panic!("expected NonZeroExit, got {other:?}"),
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn test_non_zero_exit_keeps_real_stderr() {
        let mut cmd = Command::new("sh");
        cmd.args([
            "-c",
            r#"printf '{"data":{"error":"json"}}'; echo 'Error: no beads database found' >&2; exit 1"#,
        ]);
        cmd.stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());
        match spawn_and_collect(&mut cmd, 5).await {
            Err(BdError::NonZeroExit { stderr, .. }) => {
                assert_eq!(stderr.trim(), "Error: no beads database found");
            }
            other => panic!("expected NonZeroExit, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn test_non_zero_exit() {
        if skip_if_no_bd().await {
            return;
        }
        // `bd` with an unknown subcommand exits non-zero with a
        // usage error on stderr.
        let result = run_bd(
            &["definitely-not-a-real-subcommand-xyz"],
            &std::env::current_dir().unwrap(),
        )
        .await;
        match result {
            Err(BdError::NonZeroExit { code, stderr, .. }) => {
                assert_ne!(code, 0, "non-zero exit should have non-zero code");
                assert!(!stderr.is_empty(), "stderr should be captured");
            }
            other => panic!("expected NonZeroExit, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn test_schema_version_eq_1() {
        if skip_if_no_bd().await {
            return;
        }
        let tmp = TempDir::new().expect("create tempdir");
        init_bd_workspace(&tmp).await;
        let version = check_schema_version(tmp.path())
            .await
            .expect("schema_version");
        assert_eq!(version, 1, "expected schema_version == 1, got {version}");
    }

    /// A child that writes far more than a pipe buffer to stdout and
    /// stderr before exiting completes inside the deadline: both
    /// pipes are drained while it runs (Collier-s8j).
    #[cfg(unix)]
    #[tokio::test]
    async fn full_pipes_do_not_block_the_caller() {
        let mut cmd = Command::new("sh");
        cmd.args([
            "-c",
            "head -c 2000000 /dev/zero | tr '\\0' e >&2; head -c 2000000 /dev/zero | tr '\\0' o",
        ])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
        let started = Instant::now();
        match spawn_and_collect(&mut cmd, 10).await {
            Ok(BdOutput::Text { value }) => assert_eq!(value.len(), 2_000_000),
            other => panic!("expected text output, got {other:?}"),
        }
        assert!(started.elapsed() < Duration::from_secs(10));
    }

    /// A child that keeps its pipes open past the deadline (output
    /// first, then a hang) times out, is killed, and the next call
    /// still works.
    #[cfg(unix)]
    #[tokio::test]
    async fn timeout_kills_the_child_and_the_next_call_runs() {
        let tmp = TempDir::new().expect("tempdir");
        let pid_file = tmp.path().join("pid");
        let script = format!(
            "echo $$ > {}; head -c 200000 /dev/zero; exec sleep 30",
            pid_file.display()
        );
        let mut cmd = Command::new("sh");
        cmd.args(["-c", &script])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());
        // Deliberately no kill_on_drop: the timeout path must kill on
        // its own.
        let started = Instant::now();
        let result = spawn_and_collect(&mut cmd, 1).await;
        assert!(
            matches!(result, Err(BdError::Timeout { seconds: 1 })),
            "{result:?}"
        );
        assert!(started.elapsed() < Duration::from_millis(2500));
        let pid = std::fs::read_to_string(&pid_file)
            .expect("pid")
            .trim()
            .to_string();
        assert!(
            wait_until_gone(&pid).await,
            "child {pid} outlived its deadline"
        );

        let mut next = Command::new("sh");
        next.args(["-c", "printf ok"])
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());
        assert!(matches!(
            spawn_and_collect(&mut next, 5).await,
            Ok(BdOutput::Text { value }) if value == "ok"
        ));
    }

    /// Dropping the call (an explicit cancel) kills the child.
    #[cfg(unix)]
    #[tokio::test]
    async fn cancelling_the_call_kills_the_child() {
        let tmp = TempDir::new().expect("tempdir");
        let pid_file = tmp.path().join("pid");
        let script = format!("echo $$ > {}; exec sleep 30", pid_file.display());
        let mut cmd = Command::new("sh");
        cmd.args(["-c", &script])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);
        let call = spawn_and_collect(&mut cmd, 30);
        let cancelled = tokio::time::timeout(Duration::from_millis(500), call).await;
        assert!(cancelled.is_err(), "the call should still be running");
        let pid = std::fs::read_to_string(&pid_file)
            .expect("pid")
            .trim()
            .to_string();
        assert!(
            wait_until_gone(&pid).await,
            "cancelled child {pid} kept running"
        );
    }

    /// Success and failure output stay apart: stdout is the result,
    /// stderr the error.
    #[cfg(unix)]
    #[tokio::test]
    async fn success_and_error_output_stay_distinguishable() {
        let mut ok = Command::new("sh");
        ok.args(["-c", "printf '{\"data\":[]}'; echo warn >&2"])
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());
        assert!(matches!(
            spawn_and_collect(&mut ok, 5).await,
            Ok(BdOutput::Json { .. })
        ));
        let mut fail = Command::new("sh");
        fail.args(["-c", "printf partial; echo boom >&2; exit 3"])
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());
        match spawn_and_collect(&mut fail, 5).await {
            Err(BdError::NonZeroExit {
                code,
                stdout,
                stderr,
            }) => {
                assert_eq!(
                    (code, stdout.as_str(), stderr.trim()),
                    (3, "partial", "boom")
                );
            }
            other => panic!("expected NonZeroExit, got {other:?}"),
        }
    }

    /// Poll until `pid` no longer runs (`kill -0` fails), up to 3 s.
    #[cfg(unix)]
    async fn wait_until_gone(pid: &str) -> bool {
        for _ in 0..60 {
            let alive = std::process::Command::new("kill")
                .args(["-0", pid])
                .stderr(std::process::Stdio::null())
                .status()
                .is_ok_and(|s| s.success());
            if !alive {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        false
    }

    #[test]
    fn test_parse_version_string_accepts_homebrew_suffix() {
        let (major, minor, patch) =
            parse_version_string("bd version 1.0.5 (Homebrew)").expect("parse 1.0.5");
        assert_eq!((major, minor, patch), (1, 0, 5));
    }

    #[test]
    fn test_parse_version_string_rejects_garbage() {
        let result = parse_version_string("not a version string");
        assert!(
            matches!(result, Err(BdError::ParseError { .. })),
            "expected ParseError, got {result:?}"
        );
    }

    #[test]
    fn test_parse_version_string_rejects_two_components() {
        // 1.0 with no patch is not enough — the regex requires three
        // numeric components.
        let result = parse_version_string("bd version 1.0");
        assert!(
            matches!(result, Err(BdError::ParseError { .. })),
            "expected ParseError, got {result:?}"
        );
    }

    #[tokio::test]
    async fn test_run_bd_command_wrapper_contract() {
        // Confirms the `&[&str]` / `&Path` argument contract holds
        // for the public API: the runner must accept borrowed
        // arguments and return a typed `BdOutput`.
        if skip_if_no_bd().await {
            return;
        }
        let args: Vec<&str> = vec!["--version"];
        let cwd = std::env::current_dir().unwrap();
        let result = run_bd(&args, &cwd).await;
        assert!(matches!(result, Ok(BdOutput::Text { .. })));
    }

    /// A mise project's environment reaches the child; its PATH is the
    /// base of the child PATH, and the canonical envelope flag wins.
    #[test]
    fn test_build_bd_command_applies_project_env() {
        let launch = BdLaunch {
            path: PathBuf::from("/tools/bd"),
            env: vec![
                ("BEADS_EXAMPLE".to_owned(), "from-mise".to_owned()),
                ("BD_JSON_ENVELOPE".to_owned(), "0".to_owned()),
                ("PATH".to_owned(), "/project/tools/bin".to_owned()),
            ],
            source: BdSource::ProjectMise,
        };
        let cmd = build_bd_command(&launch, &["list"], Path::new("/tmp"));
        let envs: Vec<(String, Option<String>)> = cmd
            .as_std()
            .get_envs()
            .map(|(k, v)| {
                (
                    k.to_string_lossy().into_owned(),
                    v.map(|v| v.to_string_lossy().into_owned()),
                )
            })
            .collect();
        let get = |key: &str| {
            envs.iter()
                .find(|(k, _)| k == key)
                .and_then(|(_, v)| v.clone())
        };
        assert_eq!(get("BEADS_EXAMPLE").as_deref(), Some("from-mise"));
        assert_eq!(get("BD_JSON_ENVELOPE").as_deref(), Some("1"));
        let path = get("PATH").expect("PATH set");
        assert!(path.starts_with("/project/tools/bin"), "got {path}");
    }

    #[test]
    fn test_unreachable_cause_reads_dolt_status() {
        let status = "Dolt server: not reachable (external)\n  Host:     db.example.com\n  Port:     3307\n  Database: app\n  Error:    dial tcp: lookup db.example.com on 192.0.2.1:53: no such host\n";
        assert_eq!(
            unreachable_cause(status).as_deref(),
            Some("Dolt server unreachable at db.example.com:3307: dial tcp: lookup db.example.com on 192.0.2.1:53: no such host")
        );
        assert_eq!(
            unreachable_cause("Dolt server: running\n  Port: 3307"),
            None
        );
    }

    /// A project folder that was moved or deleted is not "bd missing".
    #[cfg(unix)]
    #[tokio::test]
    async fn test_missing_working_directory_is_not_a_missing_bd() {
        let tmp = TempDir::new().expect("tempdir");
        let gone = tmp.path().join("gone");
        let mut cmd = Command::new("/bin/sh");
        cmd.args(["-c", "true"]).current_dir(&gone);
        assert_eq!(
            spawn_and_collect(&mut cmd, 5).await,
            Err(BdError::NotARepo {
                path: gone.display().to_string()
            })
        );
    }

    #[test]
    fn test_build_bd_command_sets_envelope_env() {
        // Snapshot-style: the command we hand to tokio must include
        // `BD_JSON_ENVELOPE=1` (envelope mode) and the caller's args.
        let launch = BdLaunch {
            path: PathBuf::from("bd"),
            env: Vec::new(),
            source: BdSource::Path,
        };
        let cmd = build_bd_command(&launch, &["list"], Path::new("/tmp"));
        let debug = format!("{cmd:?}");
        assert!(
            debug.contains("BD_JSON_ENVELOPE"),
            "expected BD_JSON_ENVELOPE in command, got {debug}"
        );
        assert!(
            debug.contains("list"),
            "expected arg `list` in command, got {debug}"
        );
    }

    /// Used by `test_run_bd_command_wrapper_contract` to silence
    /// the unused-import warning on PathBuf in this module.
    #[allow(dead_code)]
    fn _path_buf_marker() -> PathBuf {
        PathBuf::new()
    }
}
