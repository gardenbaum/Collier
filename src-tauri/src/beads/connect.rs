//! Server connections (wave 2027 A1): `bd connect` points a workspace
//! at a `bd serve` (or hosted beads) URL. The workspace then has no
//! local database; every bd call goes over HTTP, and `bd disconnect`
//! brings the local backend back.
//!
//! Collier shows the connection (URL, protocol, project) and which
//! credential bd would send (`bd auth status`, the token ladder), and
//! whether the server answers. Tokens themselves never pass through
//! Collier: bd reads them from the environment, a helper command or
//! the credentials file.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use specta::Type;

use crate::beads::{runner, BdError, BdResult};

/// One rung of bd's credential ladder, in bd's words.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AuthRung {
    /// `env_token`, `env_command`, `credentials_file`.
    pub rung: String,
    /// `unset`, `set`, `not_found`, `found`, `no_section`, …
    pub state: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ServerConnection {
    pub connected: bool,
    pub url: Option<String>,
    /// `v0` or `bdp`.
    pub protocol: Option<String>,
    pub project_id: Option<String>,
    /// The rung bd would send a credential from; `none` when it sends
    /// none (right for a loopback `bd serve` without a token file).
    pub auth_active: Option<String>,
    pub auth_rungs: Vec<AuthRung>,
    /// Whether the server answered a read just now.
    pub reachable: bool,
    /// What went wrong when it did not, in bd's words.
    pub error: Option<String>,
}

/// What `bd connect <url>` learnt from the server's handshake.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ConnectResult {
    pub url: String,
    pub protocol: Option<String>,
    pub project_id: Option<String>,
    pub issue_prefix: Option<String>,
    pub server_version: Option<String>,
}

fn text(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

fn json_of(output: runner::BdOutput) -> Value {
    match output {
        runner::BdOutput::Json { value } => value.get("data").cloned().unwrap_or(value),
        runner::BdOutput::Text { .. } => Value::Null,
    }
}

/// `bd connect --json` without an argument, plus `bd auth status`.
fn parse_connection(connect: &Value, auth: &Value) -> ServerConnection {
    let auth_rungs = auth
        .get("rungs")
        .and_then(Value::as_array)
        .map(|rungs| {
            rungs
                .iter()
                .filter_map(|r| {
                    Some(AuthRung {
                        rung: text(r, "rung")?,
                        state: text(r, "state").unwrap_or_default(),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    ServerConnection {
        connected: connect.get("connected").and_then(Value::as_bool) == Some(true),
        url: text(connect, "url"),
        protocol: text(connect, "protocol"),
        project_id: text(connect, "project_id"),
        auth_active: text(auth, "active"),
        auth_rungs,
        reachable: false,
        error: None,
    }
}

fn parse_connect_result(value: &Value, asked: &str) -> ConnectResult {
    ConnectResult {
        url: text(value, "url").unwrap_or_else(|| asked.to_owned()),
        protocol: text(value, "protocol"),
        project_id: text(value, "project_id"),
        issue_prefix: text(value, "issue_prefix"),
        server_version: text(value, "bd_version"),
    }
}

/// The first line of what bd said about a failed call.
fn failure_text(error: &BdError) -> String {
    let raw = match error {
        BdError::NonZeroExit { stderr, stdout, .. } => {
            if stderr.trim().is_empty() {
                stdout.clone()
            } else {
                stderr.clone()
            }
        }
        other => format!("{other:?}"),
    };
    raw.lines()
        .map(|l| l.trim().trim_start_matches("Error:").trim())
        .find(|l| !l.is_empty())
        .unwrap_or("")
        .to_owned()
}

/// Only http(s) URLs with a host; bd checks the rest in its handshake.
pub fn valid_url(url: &str) -> bool {
    let Some(rest) = url
        .strip_prefix("http://")
        .or_else(|| url.strip_prefix("https://"))
    else {
        return false;
    };
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    !host.is_empty() && !url.chars().any(char::is_whitespace)
}

async fn connection(path: &Path) -> BdResult<ServerConnection> {
    let connect = json_of(runner::run_bd(&["--readonly", "connect", "--json"], path).await?);
    if connect.get("connected").and_then(Value::as_bool) != Some(true) {
        return Ok(parse_connection(&connect, &Value::Null));
    }
    let auth = runner::run_bd(&["--readonly", "auth", "status", "--json"], path)
        .await
        .map(json_of)
        .unwrap_or(Value::Null);
    let mut status = parse_connection(&connect, &auth);
    match runner::run_bd(&["--readonly", "count", "--json"], path).await {
        Ok(_) => status.reachable = true,
        Err(e) => status.error = Some(failure_text(&e)),
    }
    Ok(status)
}

/// The workspace's server connection, and whether the server answers.
#[tauri::command]
pub async fn bd_connection(cwd: String) -> BdResult<ServerConnection> {
    connection(&PathBuf::from(&cwd)).await
}

/// `bd connect <url>`: bd checks the server first and changes nothing
/// unless the handshake succeeds. `--force` because a workspace with
/// its own database needs it: bd leaves that database in place, and
/// `bd disconnect` brings it back.
#[tauri::command]
pub async fn bd_connect(
    cwd: String,
    url: String,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<ConnectResult> {
    let url = url.trim().trim_end_matches('/').to_owned();
    if !valid_url(&url) {
        return Err(BdError::ParseError {
            message: format!("not an http(s) URL: {url}"),
        });
    }
    let output = runner::run_bd_locked(
        &write_lock,
        &["connect", &url, "--force", "--json"],
        &PathBuf::from(&cwd),
    )
    .await?;
    Ok(parse_connect_result(&json_of(output), &url))
}

/// `bd disconnect`: the workspace uses its local backend again.
#[tauri::command]
pub async fn bd_disconnect(
    cwd: String,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<()> {
    runner::run_bd_locked(&write_lock, &["disconnect", "--json"], &PathBuf::from(&cwd)).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_a_connection_and_the_credential_ladder() {
        let connect = json!({
            "beads_dir": "/w/.beads", "connected": true, "protocol": "v0",
            "project_id": "0e3a", "url": "http://127.0.0.1:47990"
        });
        let auth = json!({
            "url": "http://127.0.0.1:47990", "active": "none",
            "rungs": [
                {"rung": "env_token", "state": "unset", "variable": "BEADS_HTTP_TOKEN"},
                {"rung": "credentials_file", "state": "not_found"},
                {"state": "odd"}
            ]
        });
        let c = parse_connection(&connect, &auth);
        assert!(c.connected);
        assert_eq!(c.url.as_deref(), Some("http://127.0.0.1:47990"));
        assert_eq!(c.protocol.as_deref(), Some("v0"));
        assert_eq!(c.auth_active.as_deref(), Some("none"));
        assert_eq!(c.auth_rungs.len(), 2);
        assert_eq!(c.auth_rungs[1].state, "not_found");
    }

    #[test]
    fn a_local_workspace_is_not_connected() {
        let c = parse_connection(
            &json!({"backend": "dolt", "connected": false}),
            &Value::Null,
        );
        assert!(!c.connected);
        assert_eq!(c.url, None);
        assert!(c.auth_rungs.is_empty());
    }

    #[test]
    fn keeps_what_the_handshake_said() {
        let r = parse_connect_result(
            &json!({"api_version": "v0", "bd_version": "1.5.1", "issue_prefix": "sv",
                    "project_id": "p", "protocol": "v0", "url": "http://h:1"}),
            "http://h:1/",
        );
        assert_eq!(r.server_version.as_deref(), Some("1.5.1"));
        assert_eq!(r.issue_prefix.as_deref(), Some("sv"));
        assert_eq!(
            parse_connect_result(&Value::Null, "http://x").url,
            "http://x"
        );
    }

    #[test]
    fn accepts_only_http_urls_with_a_host() {
        assert!(valid_url("http://127.0.0.1:47990"));
        assert!(valid_url("https://beads.example.com/team"));
        assert!(!valid_url("ftp://x"));
        assert!(!valid_url("http://"));
        assert!(!valid_url("http://a b"));
        assert!(!valid_url("127.0.0.1:47990"));
    }

    #[test]
    fn says_what_failed_in_one_line() {
        let e = BdError::NonZeroExit {
            code: 1,
            stderr: "Error: connecting to http://h: cannot reach bd serve\nmore".into(),
            stdout: String::new(),
        };
        assert_eq!(
            failure_text(&e),
            "connecting to http://h: cannot reach bd serve"
        );
    }
}
