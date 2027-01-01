//! Personal beads services (wave 2027 A2/A3): `bd remote` keeps a
//! per-user list of named `bd serve` / hosted beads URLs with a login
//! each. A name then works in three places: `bd connect NAME` (the
//! workspace talks to that service with its login), qualified ids
//! `//NAME/ID` (`bd show //team/sv-1` reads one issue from another
//! service), and `-R NAME` on any command.
//!
//! A token for `bd remote login --with-token` goes from the form to
//! bd's stdin and from there into the OS keychain (or bd's owner-only
//! file store); Collier keeps no copy and logs none.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use specta::Type;
use tokio::io::AsyncWriteExt;

use crate::beads::{adapter, runner, BdError, BdResult, Issue};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BeadsService {
    pub name: String,
    pub uri: String,
    /// `signedIn`, `signedOut`, … as bd reports it.
    pub login_state: String,
    /// The fallback service for commands without a connection.
    pub user_default: bool,
}

/// Outcome of `bd remote status NAME --check`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ServiceCheck {
    pub accepted: bool,
    pub error: Option<String>,
}

const RESERVED: [&str; 11] = [
    "add",
    "list",
    "show",
    "remove",
    "default",
    "help",
    "login",
    "logout",
    "whoami",
    "status",
    "providers",
];

/// bd's rule for a service name: letters, digits, `-`, `_`, starting
/// with a letter or digit, not a subcommand.
pub fn valid_name(name: &str) -> bool {
    let mut chars = name.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphanumeric())
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        && name.len() <= 64
        && !RESERVED.contains(&name)
}

/// `//NAME/ID` with a valid name and a plain id (no revision pin).
pub fn parse_qualified(reference: &str) -> Option<(&str, &str)> {
    let (name, id) = reference.strip_prefix("//")?.split_once('/')?;
    let plain = !id.is_empty()
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    (valid_name(name) && plain).then_some((name, id))
}

/// The `data` payload of a JSON answer (envelope or bare), `Null` for text.
pub(crate) fn data(output: runner::BdOutput) -> Value {
    match output {
        runner::BdOutput::Json { value } => value.get("data").cloned().unwrap_or(value),
        runner::BdOutput::Text { .. } => Value::Null,
    }
}

fn text(value: &Value, key: &str) -> Option<String> {
    value.get(key).and_then(Value::as_str).map(str::to_owned)
}

fn parse_services(value: &Value) -> Vec<BeadsService> {
    value
        .as_array()
        .map(|list| {
            list.iter()
                .filter_map(|s| {
                    Some(BeadsService {
                        name: text(s, "name")?,
                        uri: text(s, "uri").unwrap_or_default(),
                        login_state: text(s, "loginState").unwrap_or_default(),
                        user_default: s.get("userDefault").and_then(Value::as_bool) == Some(true),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn parse_check(value: &Value) -> ServiceCheck {
    ServiceCheck {
        accepted: value.get("accepted").and_then(Value::as_bool) == Some(true),
        error: value
            .get("error")
            .and_then(|e| e.get("message").or(Some(e)))
            .and_then(Value::as_str)
            .map(str::to_owned),
    }
}

fn need_name(name: &str) -> BdResult<()> {
    if valid_name(name) {
        Ok(())
    } else {
        Err(BdError::InvalidInput {
            message: format!("not a service name: {name}"),
        })
    }
}

/// bd answers a refused `bd remote` call with `{"error": {...}}` and
/// exit 1; keep its message.
async fn run(args: &[&str], cwd: &Path) -> BdResult<Value> {
    Ok(data(runner::run_bd(args, cwd).await?))
}

#[tauri::command]
pub async fn bd_services(cwd: String) -> BdResult<Vec<BeadsService>> {
    Ok(parse_services(
        &run(&["remote", "list", "--json"], &PathBuf::from(cwd)).await?,
    ))
}

#[tauri::command]
pub async fn bd_service_add(cwd: String, name: String, url: String) -> BdResult<()> {
    need_name(&name)?;
    if !crate::beads::connect::valid_url(url.trim()) {
        return Err(BdError::InvalidInput {
            message: format!("not an http(s) URL: {url}"),
        });
    }
    run(
        &[
            "remote",
            "add",
            &name,
            url.trim().trim_end_matches('/'),
            "--json",
        ],
        &PathBuf::from(cwd),
    )
    .await?;
    Ok(())
}

#[tauri::command]
pub async fn bd_service_remove(cwd: String, name: String) -> BdResult<()> {
    need_name(&name)?;
    run(&["remote", "remove", &name, "--json"], &PathBuf::from(cwd)).await?;
    Ok(())
}

/// Make `name` the fallback service, or clear it with `None`.
#[tauri::command]
pub async fn bd_service_default(cwd: String, name: Option<String>) -> BdResult<()> {
    let path = PathBuf::from(cwd);
    match name {
        Some(name) => {
            need_name(&name)?;
            run(&["remote", "default", &name, "--json"], &path).await?
        }
        None => run(&["remote", "default", "--clear", "--json"], &path).await?,
    };
    Ok(())
}

/// `bd remote status NAME --check`: does the service accept the login?
#[tauri::command]
pub async fn bd_service_check(cwd: String, name: String) -> BdResult<ServiceCheck> {
    need_name(&name)?;
    let path = PathBuf::from(cwd);
    match runner::run_bd(&["remote", "status", &name, "--check", "--json"], &path).await {
        Ok(output) => Ok(parse_check(&data(output))),
        // A refused check still says why on stdout.
        Err(BdError::NonZeroExit { stdout, stderr, .. }) => {
            let value = serde_json::from_str::<Value>(&stdout).unwrap_or(Value::Null);
            let mut check = parse_check(value.get("data").unwrap_or(&value));
            if check.error.is_none() {
                check.error = Some(stderr.trim().to_owned()).filter(|s| !s.is_empty());
            }
            Ok(check)
        }
        Err(e) => Err(e),
    }
}

/// `bd remote login NAME --with-token`, the token on stdin.
#[tauri::command]
pub async fn bd_service_login(cwd: String, name: String, token: String) -> BdResult<()> {
    need_name(&name)?;
    let token = token.trim();
    if token.is_empty() || token.contains('\n') {
        return Err(BdError::InvalidInput {
            message: "empty or multi-line token".into(),
        });
    }
    let path = PathBuf::from(cwd);
    let mut cmd =
        runner::long_lived_bd_command(&["remote", "login", &name, "--with-token", "--json"], &path)
            .await?;
    cmd.stdin(std::process::Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| BdError::IoError {
        message: format!("start bd remote login: {e}"),
    })?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(format!("{token}\n").as_bytes())
            .await
            .map_err(|e| BdError::IoError {
                message: format!("hand the token to bd: {e}"),
            })?;
    }
    let output = tokio::time::timeout(Duration::from_secs(20), child.wait_with_output())
        .await
        .map_err(|_| BdError::Timeout { seconds: 20 })?
        .map_err(|e| BdError::IoError {
            message: format!("bd remote login: {e}"),
        })?;
    if output.status.success() {
        Ok(())
    } else {
        Err(BdError::NonZeroExit {
            code: output.status.code().unwrap_or(-1),
            stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
        })
    }
}

#[tauri::command]
pub async fn bd_service_logout(cwd: String, name: String) -> BdResult<()> {
    need_name(&name)?;
    run(&["remote", "logout", &name, "--json"], &PathBuf::from(cwd)).await?;
    Ok(())
}

/// One issue from another service: `bd show //NAME/ID`.
#[tauri::command]
pub async fn bd_show_qualified(cwd: String, reference: String) -> BdResult<Issue> {
    let reference = reference.trim();
    let Some((_, id)) = parse_qualified(reference) else {
        return Err(BdError::InvalidInput {
            message: format!("expected //NAME/ID: {reference}"),
        });
    };
    let output = runner::run_bd(&["show", reference, "--json"], &PathBuf::from(cwd)).await?;
    match output {
        runner::BdOutput::Json { value } => adapter::parse_shown(value, id),
        runner::BdOutput::Text { value } => Err(BdError::ParseError { message: value }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn names_follow_bds_rule() {
        assert!(valid_name("team"));
        assert!(valid_name("team-2_b"));
        assert!(!valid_name("-team"));
        assert!(!valid_name("te am"));
        assert!(!valid_name("login"));
        assert!(!valid_name(""));
    }

    #[test]
    fn reads_qualified_ids() {
        assert_eq!(parse_qualified("//team/sv-800"), Some(("team", "sv-800")));
        assert_eq!(
            parse_qualified("//team/sv-800.1"),
            Some(("team", "sv-800.1"))
        );
        assert_eq!(parse_qualified("sv-800"), None);
        assert_eq!(parse_qualified("//team/"), None);
        assert_eq!(parse_qualified("//team/a@rev"), None);
        assert_eq!(parse_qualified("//login/x"), None);
    }

    #[test]
    fn lists_services_with_their_login() {
        let list = parse_services(&json!([
            {"loginState": "signedIn", "name": "secure", "uri": "http://h:1", "userDefault": true},
            {"name": "team", "uri": "http://h:2"},
            {"uri": "nameless"}
        ]));
        assert_eq!(list.len(), 2);
        assert!(list[0].user_default);
        assert_eq!(list[0].login_state, "signedIn");
        assert_eq!(list[1].login_state, "");
    }

    #[test]
    fn reads_a_check() {
        assert!(parse_check(&json!({"accepted": true, "checked": true})).accepted);
        let refused = parse_check(
            &json!({"checked": true, "error": {"code": "unavailable", "message": "no usable selected login"}}),
        );
        assert!(!refused.accepted);
        assert_eq!(refused.error.as_deref(), Some("no usable selected login"));
    }
}
