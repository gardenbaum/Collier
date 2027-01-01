//! `bd serve` as the issue source of Dolt-server workspaces (Tempo-01
//! package 3).
//!
//! In server mode bd can answer over HTTP on loopback (`bd serve`, bd
//! 1.4.2). One long-lived process per workspace then replaces one bd
//! process per full read: at 1,000 issues the list takes about 70 ms
//! over HTTP against 170 ms through the CLI, and the count 2 ms. Embedded
//! workspaces refuse `bd serve` ("requires a Dolt SQL server"), so they
//! keep the CLI.
//!
//! Only the reads that cost are served here: the full list ([`all`]) and
//! the count. Everything else (filtered lists, `show`, `query`, writes)
//! stays on the CLI: same answers, and the write lock lives there. Every
//! served read falls back to the CLI when the server does not answer,
//! and a server that failed is dropped, so the next read starts from
//! the CLI again.
//!
//! [`all`]: crate::beads::adapter::IssueSource::all

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;

use serde::Deserialize;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Child;

use crate::beads::adapter::{Cli, IssueSource, Lane, Reply};
use crate::beads::{BdError, BdResult, Issue};

/// How long `bd serve` may take to say where it listens.
const START_TIMEOUT: Duration = Duration::from_secs(15);

/// Upper bound for one served read; the CLI answers when it passes.
const READ_TIMEOUT: Duration = Duration::from_secs(20);

/// Rows per page of a full read. bd serve pages with `has_more`; one
/// page holds every workspace Collier is built for (10,000 issues).
const PAGE: usize = 50_000;

/// A running `bd serve` for one workspace.
pub struct Served {
    base: String,
    client: reqwest::Client,
    /// The process; killed when the last handle goes (`kill_on_drop`).
    _child: Child,
}

/// Who serves a workspace: the watcher that owns the server (its stop
/// flag) and the server.
struct Entry {
    owner: Arc<AtomicBool>,
    served: Arc<Served>,
}

static SERVED: LazyLock<Mutex<HashMap<PathBuf, Entry>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn key(cwd: &Path) -> PathBuf {
    std::fs::canonicalize(cwd).unwrap_or_else(|_| cwd.to_path_buf())
}

/// The served source for `cwd`, if one runs.
pub fn served(cwd: &Path) -> Option<Arc<Served>> {
    SERVED
        .lock()
        .expect("served map poisoned")
        .get(&key(cwd))
        .map(|entry| entry.served.clone())
}

/// Start `bd serve` for the Dolt-server workspace `cwd` on behalf of
/// the watcher whose stop flag is `owner`, and use it for the
/// workspace's full reads from now on. A workspace that is served
/// already keeps its server and passes it to the new owner (a watcher
/// replacing one for the same repo). Errors leave the CLI in charge.
pub async fn start(cwd: &Path, owner: Arc<AtomicBool>) -> BdResult<()> {
    if adopt(cwd, &owner) {
        return Ok(());
    }
    let served = Arc::new(spawn(cwd).await?);
    // Answers like the CLI, or it is not used at all.
    served.count().await?;
    let mut map = SERVED.lock().expect("served map poisoned");
    // The watcher stopped while the server came up: nobody needs it.
    if owner.load(Ordering::SeqCst) {
        return Ok(());
    }
    log::info!("bd serve for {} at {}", cwd.display(), served.base);
    map.insert(key(cwd), Entry { owner, served });
    Ok(())
}

/// Hand a running server to `owner`. True when nothing is left to
/// start: the server was handed over, or `owner` stopped already (a
/// late start of a replaced watcher must not take the server from the
/// live one, or the live one's stop would leave it running).
fn adopt(cwd: &Path, owner: &Arc<AtomicBool>) -> bool {
    let mut map = SERVED.lock().expect("served map poisoned");
    if owner.load(Ordering::SeqCst) {
        return true;
    }
    match map.get_mut(&key(cwd)) {
        Some(entry) => {
            entry.owner = owner.clone();
            true
        }
        None => false,
    }
}

/// The watcher `owner` stopped: stop serving `cwd` unless another
/// watcher took the server over. The process ends once no read holds
/// it any more.
pub fn stop(cwd: &Path, owner: &Arc<AtomicBool>) {
    let mut map = SERVED.lock().expect("served map poisoned");
    if map
        .get(&key(cwd))
        .is_some_and(|entry| Arc::ptr_eq(&entry.owner, owner))
    {
        map.remove(&key(cwd));
    }
}

/// The workspace switched its backend (`bd connect`/`disconnect`):
/// whatever served it before no longer answers for it.
pub fn forget(cwd: &Path) {
    SERVED
        .lock()
        .expect("served map poisoned")
        .remove(&key(cwd));
}

/// `served` failed: drop it, unless a newer server replaced it.
fn drop_failed(cwd: &Path, served: &Arc<Served>) {
    let mut map = SERVED.lock().expect("served map poisoned");
    if map
        .get(&key(cwd))
        .is_some_and(|entry| Arc::ptr_eq(&entry.served, served))
    {
        map.remove(&key(cwd));
    }
}

/// The loopback client for one server.
fn http_client() -> BdResult<reqwest::Client> {
    // Same provider the updater installs (tauri-plugin-updater 2.14):
    // reqwest panics without one, and these requests never use TLS, so
    // ring's missing post-quantum key exchange does not matter here.
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    reqwest::Client::builder()
        // Loopback only: a system proxy must never see these requests.
        .no_proxy()
        .timeout(READ_TIMEOUT)
        .build()
        .map_err(|e| BdError::IoError {
            message: format!("http client: {e}"),
        })
}

async fn spawn(cwd: &Path) -> BdResult<Served> {
    let mut cmd =
        crate::beads::runner::long_lived_bd_command(&["serve", "--addr", "127.0.0.1:0"], cwd)
            .await?;
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    let mut child = cmd.spawn().map_err(|e| BdError::IoError {
        message: format!("bd serve: {e}"),
    })?;
    let stderr = child.stderr.take().ok_or_else(|| BdError::IoError {
        message: "bd serve: no stderr".into(),
    })?;
    let mut lines = BufReader::new(stderr).lines();
    let addr = tokio::time::timeout(START_TIMEOUT, async {
        while let Ok(Some(line)) = lines.next_line().await {
            if let Some(addr) = listen_addr(&line) {
                return Some(addr);
            }
            log::debug!("bd serve: {line}");
        }
        None
    })
    .await
    .ok()
    .flatten()
    .ok_or_else(|| BdError::IoError {
        message: "bd serve did not say where it listens".into(),
    })?;
    // Keep draining its log, or a full pipe would stall the server.
    tauri::async_runtime::spawn(async move {
        while let Ok(Some(line)) = lines.next_line().await {
            log::trace!("bd serve: {line}");
        }
    });
    let client = http_client()?;
    Ok(Served {
        base: format!("http://{addr}/v0/beads"),
        client,
        _child: child,
    })
}

/// `127.0.0.1:PORT` out of a `bd serve` startup line: `bd serve:
/// listening on http://127.0.0.1:PORT` or `event=startup addr=…`.
pub fn listen_addr(line: &str) -> Option<String> {
    let rest = if let Some(at) = line.find("listening on http://") {
        &line[at + "listening on http://".len()..]
    } else {
        let at = line.find(" addr=")?;
        &line[at + " addr=".len()..]
    };
    let addr: String = rest
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '.' || *c == ':')
        .collect();
    let (host, port) = addr.rsplit_once(':')?;
    (host == "127.0.0.1" && port.parse::<u16>().is_ok_and(|p| p > 0)).then_some(addr)
}

#[derive(Deserialize)]
struct Page {
    items: Vec<Issue>,
    #[serde(default)]
    has_more: bool,
    #[serde(default)]
    next_cursor: Option<String>,
}

#[derive(Deserialize)]
struct Count {
    total: u64,
}

impl Served {
    async fn get<T: serde::de::DeserializeOwned>(&self, path: &str) -> BdResult<T> {
        let url = format!("{}/{path}", self.base);
        let answer = self
            .client
            .get(&url)
            .send()
            .await
            .map_err(|e| BdError::IoError {
                message: format!("bd serve {path}: {e}"),
            })?;
        let status = answer.status();
        if !status.is_success() {
            let body = answer.text().await.unwrap_or_default();
            return Err(BdError::IoError {
                message: format!(
                    "bd serve {path}: {status} {}",
                    body.chars().take(200).collect::<String>()
                ),
            });
        }
        answer.json::<T>().await.map_err(|e| BdError::ParseError {
            message: format!("bd serve {path}: {e}"),
        })
    }

    /// Every issue, closed ones included, in `bd list`'s order
    /// (priority first: `sort=priority` matches the CLI row for row).
    async fn all(&self) -> BdResult<Vec<Issue>> {
        let mut issues = Vec::new();
        let mut cursor: Option<String> = None;
        loop {
            let mut path = format!("issues?all=true&sort=priority&limit={PAGE}");
            if let Some(cursor) = &cursor {
                path.push_str("&cursor=");
                path.push_str(cursor);
            }
            let page: Page = self.get(&path).await?;
            issues.extend(page.items);
            match page.next_cursor {
                Some(next) if page.has_more => cursor = Some(next),
                _ => return Ok(issues),
            }
        }
    }

    async fn count(&self) -> BdResult<u64> {
        Ok(self.get::<Count>("issues:count").await?.total)
    }
}

/// [`IssueSource`] of a served workspace: the full read and the count
/// over HTTP, the rest through the CLI, and the CLI again whenever the
/// server fails (which also ends serving that workspace).
pub struct ServedSource {
    served: Arc<Served>,
}

impl ServedSource {
    pub fn new(served: Arc<Served>) -> Self {
        Self { served }
    }

    fn give_up(&self, cwd: &Path, e: &BdError) {
        log::warn!(
            "bd serve for {} failed, back to the CLI: {e:?}",
            cwd.display()
        );
        drop_failed(cwd, &self.served);
    }
}

impl IssueSource for ServedSource {
    fn all<'a>(&'a self, cwd: &'a Path, lane: Lane) -> Reply<'a, Vec<Issue>> {
        Box::pin(async move {
            match self.served.all().await {
                Ok(issues) => Ok(issues),
                Err(e) => {
                    self.give_up(cwd, &e);
                    Cli.all(cwd, lane).await
                }
            }
        })
    }

    fn issues<'a>(&'a self, cwd: &'a Path, argv: &'a [&'a str]) -> Reply<'a, Vec<Issue>> {
        Cli.issues(cwd, argv)
    }

    fn updated_since<'a>(
        &'a self,
        cwd: &'a Path,
        since: &'a str,
        lane: Lane,
    ) -> Reply<'a, Vec<Issue>> {
        Cli.updated_since(cwd, since, lane)
    }

    fn count<'a>(&'a self, cwd: &'a Path, lane: Lane) -> Reply<'a, u64> {
        Box::pin(async move {
            match self.served.count().await {
                Ok(n) => Ok(n),
                Err(e) => {
                    self.give_up(cwd, &e);
                    Cli.count(cwd, lane).await
                }
            }
        })
    }

    fn show<'a>(&'a self, cwd: &'a Path, id: &'a str) -> Reply<'a, Issue> {
        Cli.show(cwd, id)
    }
}

#[cfg(test)]
mod tests {

    /// A → B → A: the first A watcher's late start must not take the
    /// server from the live A watcher (Codex on PR 372).
    #[tokio::test]
    async fn a_stopped_watcher_does_not_take_the_server() {
        let dir = std::env::temp_dir().join(format!("collier-serve-adopt-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("dir");
        let child = tokio::process::Command::new("sleep")
            .arg("30")
            .kill_on_drop(true)
            .spawn()
            .expect("sleep");
        let server = Arc::new(Served {
            base: "http://127.0.0.1:1".into(),
            client: http_client().expect("client"),
            _child: child,
        });
        let live = Arc::new(AtomicBool::new(false));
        SERVED.lock().expect("map").insert(
            key(&dir),
            Entry {
                owner: live.clone(),
                served: server,
            },
        );
        let stale = Arc::new(AtomicBool::new(true));
        assert!(adopt(&dir, &stale), "a stopped owner starts nothing");
        assert!(
            served_owner_is(&dir, &live),
            "the live owner keeps the server"
        );
        stop(&dir, &live);
        assert!(served(&dir).is_none(), "the live owner's stop ends serving");
        let _ = std::fs::remove_dir(&dir);
    }

    fn served_owner_is(cwd: &Path, owner: &Arc<AtomicBool>) -> bool {
        SERVED
            .lock()
            .expect("map")
            .get(&key(cwd))
            .is_some_and(|entry| Arc::ptr_eq(&entry.owner, owner))
    }

    use super::*;

    #[test]
    fn finds_the_address_in_either_startup_line() {
        assert_eq!(
            listen_addr("bd serve: listening on http://127.0.0.1:18777").as_deref(),
            Some("127.0.0.1:18777")
        );
        assert_eq!(
            listen_addr(
                "bd serve: 2026/12/26 19:52:11 event=startup addr=127.0.0.1:37377 mode=\"server\""
            )
            .as_deref(),
            Some("127.0.0.1:37377")
        );
        assert_eq!(listen_addr("bd serve: event=limits max_inflight=16"), None);
        assert_eq!(listen_addr("listening on http://0.0.0.0:80"), None);
        assert_eq!(listen_addr("event=startup addr=127.0.0.1:0"), None);
    }

    #[test]
    fn pages_and_counts_parse_like_bd_serve_answers() {
        let page: Page = serde_json::from_value(serde_json::json!({
            "has_more": false,
            "items": [{
                "id": "srv-1", "title": "t", "status": "open", "priority": 2,
                "issue_type": "task", "created_at": "2026-12-26T18:39:54Z",
                "labels": ["a"], "dependency_count": 0, "comment_count": 1
            }]
        }))
        .expect("page");
        assert_eq!(page.items.len(), 1);
        assert!(!page.has_more);
        let count: Count =
            serde_json::from_value(serde_json::json!({"total": 999})).expect("count");
        assert_eq!(count.total, 999);
    }

    /// Against a real Dolt-server workspace (`COLLIER_SERVE_WS`): the
    /// served full read and count answer exactly like the CLI, and the
    /// timings of both. `cargo test --release --lib serve_against_real_bd
    /// -- --ignored --nocapture`.
    #[tokio::test]
    #[ignore = "needs a Dolt-server workspace in COLLIER_SERVE_WS"]
    async fn serve_against_real_bd() {
        let ws = PathBuf::from(std::env::var("COLLIER_SERVE_WS").expect("COLLIER_SERVE_WS"));
        let owner = Arc::new(AtomicBool::new(false));
        start(&ws, owner.clone()).await.expect("bd serve starts");
        let source = crate::beads::adapter::source_for(&ws);
        let ms = |t: std::time::Instant| t.elapsed().as_millis();
        let mut cli_ms = Vec::new();
        let mut serve_ms = Vec::new();
        let mut cli = Vec::new();
        let mut by_http = Vec::new();
        for _ in 0..5 {
            let t = std::time::Instant::now();
            cli = Cli.all(&ws, Lane::Background).await.expect("cli");
            cli_ms.push(ms(t));
            let t = std::time::Instant::now();
            by_http = source.all(&ws, Lane::Background).await.expect("served");
            serve_ms.push(ms(t));
        }
        let ids = |v: &[Issue]| v.iter().map(|i| i.id.clone()).collect::<Vec<_>>();
        assert_eq!(ids(&by_http), ids(&cli), "same rows in the same order");
        assert_eq!(
            serde_json::to_value(&by_http).expect("json"),
            serde_json::to_value(&cli).expect("json"),
            "same fields"
        );
        let t = std::time::Instant::now();
        let n = source.count(&ws, Lane::Background).await.expect("count");
        let count_ms = ms(t);
        assert_eq!(n as usize, cli.len());
        cli_ms.sort_unstable();
        serve_ms.sort_unstable();
        println!(
            "issues={} cli_all_ms={cli_ms:?} served_all_ms={serve_ms:?} served_count_ms={count_ms}",
            cli.len()
        );
        assert!(served(&ws).is_some(), "still served");
        stop(&ws, &Arc::new(AtomicBool::new(false)));
        assert!(served(&ws).is_some(), "only the owner stops it");
        stop(&ws, &owner);
        assert!(served(&ws).is_none());
    }
}
