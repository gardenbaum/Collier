//! Where a workspace keeps its issues and what kind of Dolt remote it
//! syncs with.
//!
//! bd ≥ 1.0 always stores issues in Dolt. What differs between setups
//! is (a) whether that Dolt database runs embedded in every `bd`
//! process or behind a `dolt sql-server`, and (b) which Dolt remote, if
//! any, the database is pulled from and pushed to. Both are read from
//! local files only (`metadata.json`, `config.yaml`, env), so the
//! sync view and the watcher can classify a workspace without
//! spawning `bd` or touching the network.

use std::path::Path;

use serde::{Deserialize, Serialize};
use specta::Type;

/// How the workspace's Dolt database is run.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum StorageMode {
    /// Dolt runs inside every `bd` process; data in `.beads/embeddeddolt/`.
    Embedded,
    /// An external `dolt sql-server` (local or remote host).
    Server,
    /// One shared server for all projects (`~/.beads/shared-server/`).
    SharedServer,
    /// bd's per-workspace proxy in front of a child or external server.
    ProxiedServer,
    /// No local database: `bd connect` pointed the workspace at a
    /// `bd serve` (or hosted beads) URL, and every bd call goes over
    /// HTTP (bd 1.5, `metadata.json` backend `http`).
    Http,
}

/// Storage facts for the sync view. Host, port and database are only
/// known for server modes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StorageInfo {
    pub mode: StorageMode,
    pub server_host: Option<String>,
    pub server_port: Option<u16>,
    pub database: Option<String>,
    /// The server a `bd connect` workspace talks to
    /// (`.beads/http_target.json`), for [`StorageMode::Http`] only.
    pub http_url: Option<String>,
}

impl StorageInfo {
    /// True when issues live behind a SQL server, i.e. other clients
    /// can write without touching this clone's `.beads/` directory.
    pub fn is_server(&self) -> bool {
        self.mode != StorageMode::Embedded
    }
}

/// What a Dolt remote URL points at.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum RemoteKind {
    /// A git repository; Dolt keeps its data on `refs/dolt/data`.
    Git,
    /// DoltHub (`doltremoteapi.dolthub.com` or `org/repo` shorthand).
    DoltHub,
    /// A self-hosted Dolt remotesapi server (DoltLab, `dolt sql-server`
    /// with remotesapi).
    DoltServer,
    /// A directory on this machine or a mounted share (`file://`).
    LocalFolder,
    /// Object storage (`aws://`, `gs://`, `oci://`, `az://`).
    CloudStorage,
    Other,
}

/// Classify a Dolt remote URL as `bd dolt remote list` reports it.
pub fn classify_remote(url: &str) -> RemoteKind {
    let url = url.trim();
    let lower = url.to_ascii_lowercase();
    let scheme = lower.split_once("://").map(|(s, _)| s);
    let host = lower
        .split_once("://")
        .map(|(_, rest)| rest)
        .unwrap_or("")
        .split(['/', ':'])
        .next()
        .unwrap_or("")
        .rsplit('@')
        .next()
        .unwrap_or("");

    if lower.starts_with("git+")
        || scheme == Some("ssh")
        || (scheme.is_none() && lower.starts_with("git@"))
        || lower.trim_end_matches('/').ends_with(".git")
        || matches!(host, "github.com" | "gitlab.com" | "bitbucket.org")
    {
        return RemoteKind::Git;
    }
    match scheme {
        Some("file") => RemoteKind::LocalFolder,
        Some("aws" | "gs" | "oci" | "az") => RemoteKind::CloudStorage,
        Some("http" | "https") if host == "dolthub.com" || host.ends_with(".dolthub.com") => {
            RemoteKind::DoltHub
        }
        Some("http" | "https") => RemoteKind::DoltServer,
        Some(_) => RemoteKind::Other,
        None if url.starts_with('/') || url.starts_with('.') || url.contains('\\') => {
            RemoteKind::LocalFolder
        }
        // `org/repo` is Dolt's DoltHub shorthand.
        None if url.split('/').count() == 2 && !url.contains(' ') => RemoteKind::DoltHub,
        None => RemoteKind::Other,
    }
}

fn env_on(name: &str) -> bool {
    std::env::var(name)
        .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
        .unwrap_or(false)
}

fn non_empty_env(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.trim().is_empty())
}

/// `key: value` from `config.yaml`, comments and quotes stripped. bd
/// writes flat dotted keys, so a line scan is enough.
fn config_value(config: &str, key: &str) -> Option<String> {
    config.lines().find_map(|line| {
        let line = line.split('#').next().unwrap_or("");
        let (k, v) = line.split_once(':')?;
        if !k.trim().eq_ignore_ascii_case(key) {
            return None;
        }
        let v = v.trim().trim_matches(['"', '\'']).trim();
        (!v.is_empty()).then(|| v.to_string())
    })
}

fn is_loopback(host: &str) -> bool {
    matches!(host, "127.0.0.1" | "localhost" | "::1")
}

/// Read the storage setup of the workspace rooted at `repo_path`.
/// Mirrors bd's own resolution (`configfile.IsDoltServerMode`): env
/// overrides, an explicit `dolt_mode` or a non-loopback server host in
/// `metadata.json`, or `dolt.mode: server` / `dolt.shared-server: true`
/// in `config.yaml`. Everything else is embedded, bd's default.
pub fn read_storage(repo_path: &Path) -> StorageInfo {
    let beads_dir = repo_path.join(".beads");
    let meta = std::fs::read_to_string(beads_dir.join("metadata.json"))
        .ok()
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok());
    let field = |key: &str| {
        meta.as_ref()
            .and_then(|m| m.get(key))
            .and_then(|v| match v {
                serde_json::Value::String(s) => Some(s.trim().to_string()),
                serde_json::Value::Number(n) => Some(n.to_string()),
                _ => None,
            })
            .filter(|s| !s.is_empty())
    };
    let config = std::fs::read_to_string(beads_dir.join("config.yaml")).unwrap_or_default();

    let host = non_empty_env("BEADS_DOLT_SERVER_HOST")
        .or_else(|| field("dolt_server_host"))
        .or_else(|| config_value(&config, "dolt.host"));
    // bd 1.4 keeps the port it started a server on in
    // `.beads/dolt-server.port`, ahead of `metadata.json`.
    let port_file = std::fs::read_to_string(beads_dir.join("dolt-server.port"))
        .ok()
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty());
    let port = non_empty_env("BEADS_DOLT_SERVER_PORT")
        .or(port_file)
        .or_else(|| field("dolt_server_port"))
        .or_else(|| config_value(&config, "dolt.port"))
        .and_then(|p| p.parse::<u16>().ok());
    let database = field("dolt_database");

    let backend = field("backend").unwrap_or_default();
    let explicit_mode = field("dolt_mode").map(|m| m.to_ascii_lowercase());
    let shared = env_on("BEADS_DOLT_SHARED_SERVER")
        || config_value(&config, "dolt.shared-server")
            .is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true"));

    let mode = if backend == "http" {
        StorageMode::Http
    } else if !backend.is_empty() && backend != "dolt" {
        StorageMode::Embedded
    } else if shared {
        StorageMode::SharedServer
    } else if env_on("BEADS_DOLT_SERVER_MODE") {
        StorageMode::Server
    } else if let Some(mode) = explicit_mode.as_deref() {
        match mode {
            "embedded" => StorageMode::Embedded,
            "proxied-server" | "proxied_server" => StorageMode::ProxiedServer,
            _ => StorageMode::Server,
        }
    } else if field("dolt_server_host").is_some_and(|h| !is_loopback(&h))
        || config_value(&config, "dolt.mode").is_some_and(|m| m.eq_ignore_ascii_case("server"))
    {
        StorageMode::Server
    } else {
        StorageMode::Embedded
    };

    let server = !matches!(mode, StorageMode::Embedded | StorageMode::Http);
    let http_url = (mode == StorageMode::Http)
        .then(|| http_target_url(&beads_dir))
        .flatten();
    StorageInfo {
        mode,
        server_host: if server {
            Some(host.unwrap_or_else(|| "127.0.0.1".to_string()))
        } else {
            None
        },
        server_port: if server { port } else { None },
        database: if mode == StorageMode::Http {
            None
        } else {
            database
        },
        http_url,
    }
}

/// `url` of `.beads/http_target.json`, which `bd connect` writes.
fn http_target_url(beads_dir: &Path) -> Option<String> {
    let raw = std::fs::read_to_string(beads_dir.join("http_target.json")).ok()?;
    let value: serde_json::Value = serde_json::from_str(&raw).ok()?;
    value
        .get("url")
        .and_then(|u| u.as_str())
        .map(str::trim)
        .filter(|u| !u.is_empty())
        .map(str::to_owned)
}

/// SQL user and password for the workspace's Dolt server, the way bd
/// resolves them: `BEADS_DOLT_SERVER_USER` / `dolt_server_user`
/// (default `root`), password from `BEADS_DOLT_PASSWORD` in the
/// environment or `.beads/.env`.
pub fn server_credentials(repo_path: &Path) -> (String, Option<String>) {
    let beads_dir = repo_path.join(".beads");
    let meta_user = std::fs::read_to_string(beads_dir.join("metadata.json"))
        .ok()
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
        .and_then(|m| m.get("dolt_server_user")?.as_str().map(str::to_string))
        .filter(|u| !u.trim().is_empty());
    let dot_env = std::fs::read_to_string(beads_dir.join(".env")).unwrap_or_default();
    let from_dot_env = |key: &str| {
        dot_env.lines().find_map(|line| {
            let (k, v) = line
                .trim()
                .strip_prefix("export ")
                .unwrap_or(line.trim())
                .split_once('=')?;
            (k.trim() == key)
                .then(|| v.trim().trim_matches(['"', '\'']).to_string())
                .filter(|v| !v.is_empty())
        })
    };
    let user = non_empty_env("BEADS_DOLT_SERVER_USER")
        .or_else(|| from_dot_env("BEADS_DOLT_SERVER_USER"))
        .or(meta_user)
        .unwrap_or_else(|| "root".to_string());
    let password =
        non_empty_env("BEADS_DOLT_PASSWORD").or_else(|| from_dot_env("BEADS_DOLT_PASSWORD"));
    (user, password)
}

/// True when an embedded workspace has no local database yet, e.g. a
/// fresh clone: `.beads/` exists but neither `embeddeddolt/` nor
/// `dolt/` does. Server workspaces never count: their data is not in
/// this directory. Neither do workspaces whose database bd finds
/// elsewhere: a git worktree with `.beads/redirect` to the main
/// repository's `.beads/`, or a `BEADS_DIR` override.
pub fn embedded_database_missing(repo_path: &Path) -> bool {
    let beads_dir = repo_path.join(".beads");
    beads_dir.is_dir()
        && !beads_dir.join("redirect").is_file()
        && non_empty_env("BEADS_DIR").is_none()
        && read_storage(repo_path).mode == StorageMode::Embedded
        && !beads_dir.join("embeddeddolt").is_dir()
        && !beads_dir.join("dolt").is_dir()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn workspace(metadata: Option<&str>, config: Option<&str>) -> tempfile::TempDir {
        let tmp = tempfile::tempdir().expect("tempdir");
        let beads = tmp.path().join(".beads");
        std::fs::create_dir_all(&beads).expect("mkdir");
        if let Some(m) = metadata {
            std::fs::write(beads.join("metadata.json"), m).expect("write");
        }
        if let Some(c) = config {
            std::fs::write(beads.join("config.yaml"), c).expect("write");
        }
        tmp
    }

    #[test]
    fn a_bd_connect_workspace_talks_http() {
        let ws = workspace(Some(r#"{"database":"beads.db","backend":"http"}"#), None);
        std::fs::write(
            ws.path().join(".beads/http_target.json"),
            r#"{"url":"http://127.0.0.1:47990","protocol":"v0"}"#,
        )
        .expect("write");
        let info = read_storage(ws.path());
        assert_eq!(info.mode, StorageMode::Http);
        assert!(info.is_server());
        assert_eq!(info.http_url.as_deref(), Some("http://127.0.0.1:47990"));
        assert_eq!(info.server_host, None);
        assert_eq!(info.database, None);
        // Without the sidecar the mode stands, the URL is unknown.
        std::fs::remove_file(ws.path().join(".beads/http_target.json")).expect("rm");
        assert_eq!(read_storage(ws.path()).http_url, None);
    }

    #[test]
    fn classifies_remote_urls() {
        let cases = [
            ("git+https://github.com/me/repo.git", RemoteKind::Git),
            ("https://github.com/me/repo.git", RemoteKind::Git),
            ("https://github.com/me/repo", RemoteKind::Git),
            ("git+ssh://git@example.com/me/repo", RemoteKind::Git),
            ("ssh://git@example.com/me/repo", RemoteKind::Git),
            ("git@github.com:me/repo.git", RemoteKind::Git),
            ("https://dolt.example.com/collier", RemoteKind::DoltServer),
            ("http://localhost:50051/beads", RemoteKind::DoltServer),
            (
                "https://doltremoteapi.dolthub.com/me/beads",
                RemoteKind::DoltHub,
            ),
            ("me/beads", RemoteKind::DoltHub),
            ("file:///srv/beads-remote", RemoteKind::LocalFolder),
            ("/srv/beads-remote", RemoteKind::LocalFolder),
            ("aws://[table:bucket]/db", RemoteKind::CloudStorage),
            ("gs://bucket/db", RemoteKind::CloudStorage),
            ("weird://x", RemoteKind::Other),
        ];
        for (url, kind) in cases {
            assert_eq!(classify_remote(url), kind, "{url}");
        }
    }

    #[test]
    fn embedded_by_default() {
        let ws = workspace(
            Some(r#"{"backend":"dolt","dolt_mode":"embedded","dolt_database":"Collier"}"#),
            None,
        );
        let info = read_storage(ws.path());
        assert_eq!(info.mode, StorageMode::Embedded);
        assert_eq!(info.server_host, None);
        assert_eq!(info.database.as_deref(), Some("Collier"));
        assert!(!info.is_server());
        assert_eq!(info.http_url, None);

        let empty = workspace(None, None);
        assert_eq!(read_storage(empty.path()).mode, StorageMode::Embedded);
    }

    #[test]
    fn server_modes_from_metadata() {
        let ws = workspace(
            Some(
                r#"{"backend":"dolt","dolt_mode":"server","dolt_server_host":"db.example","dolt_server_port":3307,"dolt_database":"x"}"#,
            ),
            None,
        );
        let info = read_storage(ws.path());
        assert_eq!(info.mode, StorageMode::Server);
        assert_eq!(info.server_host.as_deref(), Some("db.example"));
        assert_eq!(info.server_port, Some(3307));

        let proxied = workspace(
            Some(r#"{"backend":"dolt","dolt_mode":"proxied-server"}"#),
            None,
        );
        assert_eq!(
            read_storage(proxied.path()).mode,
            StorageMode::ProxiedServer
        );

        let host_only = workspace(
            Some(r#"{"backend":"dolt","dolt_server_host":"db.example"}"#),
            None,
        );
        assert_eq!(read_storage(host_only.path()).mode, StorageMode::Server);
        let loopback = workspace(
            Some(r#"{"backend":"dolt","dolt_server_host":"127.0.0.1"}"#),
            None,
        );
        assert_eq!(read_storage(loopback.path()).mode, StorageMode::Embedded);
    }

    #[test]
    fn server_modes_from_config() {
        let ws = workspace(
            None,
            Some("# c\ndolt.mode: \"server\"  # x\ndolt.port: 3310\n"),
        );
        let info = read_storage(ws.path());
        assert_eq!(info.mode, StorageMode::Server);
        assert_eq!(info.server_host.as_deref(), Some("127.0.0.1"));
        assert_eq!(info.server_port, Some(3310));

        let shared = workspace(None, Some("dolt.shared-server: true\n"));
        assert_eq!(read_storage(shared.path()).mode, StorageMode::SharedServer);
    }

    #[test]
    fn detects_missing_embedded_database() {
        let ws = workspace(Some(r#"{"backend":"dolt","dolt_mode":"embedded"}"#), None);
        assert!(embedded_database_missing(ws.path()));
        std::fs::create_dir_all(ws.path().join(".beads/embeddeddolt")).expect("mkdir");
        assert!(!embedded_database_missing(ws.path()));

        let server = workspace(Some(r#"{"backend":"dolt","dolt_mode":"server"}"#), None);
        assert!(!embedded_database_missing(server.path()));

        // A worktree redirected to the main repository's database.
        let worktree = workspace(None, None);
        std::fs::write(worktree.path().join(".beads/redirect"), "../main/.beads\n").expect("write");
        assert!(!embedded_database_missing(worktree.path()));

        let none = tempfile::tempdir().expect("tempdir");
        assert!(!embedded_database_missing(none.path()));
    }

    #[test]
    fn port_file_wins_over_metadata() {
        let ws = workspace(
            Some(r#"{"dolt_mode":"server","dolt_server_port":3307,"dolt_database":"b"}"#),
            None,
        );
        std::fs::write(ws.path().join(".beads").join("dolt-server.port"), "41234\n")
            .expect("write");
        assert_eq!(read_storage(ws.path()).server_port, Some(41234));
    }

    #[test]
    fn server_credentials_from_metadata_and_dot_env() {
        let ws = workspace(
            Some(r#"{"dolt_mode":"server","dolt_server_user":"beads"}"#),
            None,
        );
        std::fs::write(
            ws.path().join(".beads").join(".env"),
            "# comment\nexport BEADS_DOLT_PASSWORD='s3cret'\nDOLT_REMOTE_USER=x\n",
        )
        .expect("write");
        if std::env::var_os("BEADS_DOLT_SERVER_USER").is_none()
            && std::env::var_os("BEADS_DOLT_PASSWORD").is_none()
        {
            assert_eq!(
                server_credentials(ws.path()),
                ("beads".to_string(), Some("s3cret".to_string()))
            );
        }
        let bare = workspace(Some(r#"{"dolt_mode":"server"}"#), None);
        if std::env::var_os("BEADS_DOLT_SERVER_USER").is_none() {
            assert_eq!(server_credentials(bare.path()).0, "root");
        }
    }
}
