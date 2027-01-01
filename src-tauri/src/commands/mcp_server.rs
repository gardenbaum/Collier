//! The loopback listener of Collier's read-only MCP server (wave 2027
//! C7). Protocol, access checks and tools: `beads::mcp`. The data
//! comes from the active watcher's snapshot (no bd call) and from the
//! UI context the frontend pushes with `mcp_set_context`.
//!
//! Off by default. The frontend starts it from the preferences
//! (port and token are kept there) and stops it when turned off.

use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use specta::Type;
use tauri::{AppHandle, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;

use crate::beads::insights::{evaluate, InsightsRequest};
use crate::beads::mcp::{self, Route, UiContext};
use crate::beads::watcher::WatcherState;
use crate::beads::{BdError, BdResult};

/// Largest request head accepted.
const MAX_HEAD: usize = 16 * 1024;

struct Running {
    port: u16,
    token: String,
    stop: oneshot::Sender<()>,
}

/// Managed state: the running server, if any, and the UI context.
#[derive(Default)]
pub struct McpServerState {
    running: Mutex<Option<Running>>,
    context: Mutex<UiContext>,
}

/// What the preferences show.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct McpServerStatus {
    pub running: bool,
    pub port: Option<u16>,
    /// `http://127.0.0.1:<port>/mcp` while running.
    pub url: Option<String>,
    pub token: Option<String>,
}

fn status_of(running: Option<&Running>) -> McpServerStatus {
    McpServerStatus {
        running: running.is_some(),
        port: running.map(|r| r.port),
        url: running.map(|r| format!("http://127.0.0.1:{}/mcp", r.port)),
        token: running.map(|r| r.token.clone()),
    }
}

fn io_error(message: String) -> BdError {
    BdError::IoError { message }
}

/// A new random token (32 bytes, hex).
fn new_token() -> BdResult<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| io_error(format!("token: {e}")))?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

/// Current status.
#[tauri::command]
pub fn mcp_server_status(state: tauri::State<'_, McpServerState>) -> McpServerStatus {
    let running = state.running.lock().unwrap_or_else(|e| e.into_inner());
    status_of(running.as_ref())
}

/// Start the server on `127.0.0.1:port` (restart if running). Without
/// a `token` a new one is made; the answer carries it so the
/// preferences can keep it.
#[tauri::command]
pub async fn mcp_server_start(
    app: AppHandle,
    state: tauri::State<'_, McpServerState>,
    port: u16,
    token: Option<String>,
) -> BdResult<McpServerStatus> {
    stop(&state);
    let token = match token.filter(|t| t.len() >= 32) {
        Some(t) => t,
        None => new_token()?,
    };
    let listener = TcpListener::bind(("127.0.0.1", port)).await.map_err(|e| {
        io_error(format!(
            "MCP server could not listen on 127.0.0.1:{port}: {e}"
        ))
    })?;
    let port = listener.local_addr().map(|a| a.port()).unwrap_or(port);
    let (stop_tx, stop_rx) = oneshot::channel();
    tauri::async_runtime::spawn(serve(app, listener, port, token.clone(), stop_rx));
    log::info!("MCP server listening on 127.0.0.1:{port}");
    let mut running = state.running.lock().unwrap_or_else(|e| e.into_inner());
    *running = Some(Running {
        port,
        token,
        stop: stop_tx,
    });
    Ok(status_of(running.as_ref()))
}

fn stop(state: &McpServerState) {
    let mut running = state.running.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(r) = running.take() {
        let _ = r.stop.send(());
        log::info!("MCP server stopped");
    }
}

/// Stop the server.
#[tauri::command]
pub fn mcp_server_stop(state: tauri::State<'_, McpServerState>) -> McpServerStatus {
    stop(&state);
    status_of(None)
}

/// The frontend reports what the person has open.
#[tauri::command]
pub fn mcp_set_context(state: tauri::State<'_, McpServerState>, context: UiContext) {
    *state.context.lock().unwrap_or_else(|e| e.into_inner()) = context;
}

async fn serve(
    app: AppHandle,
    listener: TcpListener,
    port: u16,
    token: String,
    mut stop: oneshot::Receiver<()>,
) {
    loop {
        tokio::select! {
            _ = &mut stop => return,
            accepted = listener.accept() => {
                let Ok((stream, _)) = accepted else { continue };
                let app = app.clone();
                let token = token.clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(e) = connection(app, stream, port, &token).await {
                        log::debug!("MCP connection: {e}");
                    }
                });
            }
        }
    }
}

async fn connection(
    app: AppHandle,
    mut stream: TcpStream,
    port: u16,
    token: &str,
) -> std::io::Result<()> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    let head_end = loop {
        let n = tokio::time::timeout(std::time::Duration::from_secs(10), stream.read(&mut chunk))
            .await
            .map_err(|_| std::io::Error::other("timeout"))??;
        if n == 0 {
            return Ok(());
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break i + 4;
        }
        if buf.len() > MAX_HEAD {
            return stream
                .write_all(&mcp::response(400, "text/plain", "head too large"))
                .await;
        }
    };
    let Some(head) = mcp::parse_head(&String::from_utf8_lossy(&buf[..head_end])) else {
        return stream
            .write_all(&mcp::response(400, "text/plain", "bad request"))
            .await;
    };
    if let Err((status, message)) = mcp::authorize(&head, token, port) {
        return stream
            .write_all(&mcp::response(status, "text/plain", message))
            .await;
    }
    if head.method != "POST" {
        return stream
            .write_all(&mcp::response(405, "text/plain", "POST only"))
            .await;
    }
    let length = head.content_length();
    if length > mcp::MAX_BODY {
        return stream
            .write_all(&mcp::response(413, "text/plain", "body too large"))
            .await;
    }
    let mut body = buf[head_end..].to_vec();
    while body.len() < length {
        let n = stream.read(&mut chunk).await?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&chunk[..n]);
    }
    body.truncate(length);
    let reply = match serde_json::from_slice::<Value>(&body) {
        Ok(message) => answer(&app, &message).await,
        Err(_) => Some(mcp::rpc_error(&Value::Null, -32700, "parse error")),
    };
    let bytes = match reply {
        Some(value) => mcp::response(200, "application/json", &value.to_string()),
        None => mcp::response(202, "text/plain", ""),
    };
    stream.write_all(&bytes).await
}

async fn answer(app: &AppHandle, message: &Value) -> Option<Value> {
    let version = app.package_info().version.to_string();
    match mcp::route(message, &version) {
        Route::Reply(value) => Some(value),
        Route::Accepted => None,
        Route::Tool { id, name, args } => {
            Some(mcp::tool_result(&id, run_tool(app, &name, &args).await))
        }
    }
}

async fn run_tool(app: &AppHandle, name: &str, args: &Value) -> Result<Value, String> {
    let context = app
        .state::<McpServerState>()
        .context
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    if name == "collier_context" {
        return Ok(context_json(app, &context).await);
    }
    let workspace = context
        .workspace
        .clone()
        .ok_or_else(|| "No workspace is open in Collier.".to_owned())?;
    let view = app
        .state::<WatcherState>()
        .view_or_next_read(&workspace)
        .await
        .ok_or_else(|| format!("Collier has not read {workspace} yet; try again shortly."))?;
    match name {
        "collier_issue" => {
            let id = args.get("id").and_then(Value::as_str).unwrap_or_default();
            let issue = view
                .rows()
                .iter()
                .find(|i| i.id == id)
                .ok_or_else(|| format!("No issue {id} in {workspace}."))?;
            serde_json::to_value(issue.as_ref()).map_err(|e| e.to_string())
        }
        "collier_attention" | "collier_agents" => {
            // `next` and agents with only ready work come from the
            // ready set, resolved as the Ready view does (snapshot
            // model where it is trusted, bd otherwise).
            let now = chrono::Utc::now();
            let ready_ids =
                crate::beads::ready_blocked::ready_for(&app.state::<WatcherState>(), &workspace)
                    .await
                    .map_err(|e| format!("{e:?}"))?
                    .into_iter()
                    .map(|row| row.id)
                    .collect();
            let request = InsightsRequest {
                ready_ids,
                now_ms: now.timestamp_millis() as f64,
                next_limit: 3,
            };
            let rules = crate::beads::rules::current();
            let insights = evaluate(view.rows(), &request, &rules, Some(view.revision));
            let titles = |id: &str| {
                view.rows()
                    .iter()
                    .find(|i| i.id == id)
                    .map(|i| i.title.clone())
                    .unwrap_or_default()
            };
            if name == "collier_attention" {
                let items: Vec<Value> = insights
                    .attention
                    .iter()
                    .map(|a| {
                        json!({"id": a.id, "title": titles(&a.id), "kind": a.kind,
                            "hours": a.hours, "days": a.days})
                    })
                    .collect();
                Ok(json!({"workspace": workspace, "items": items}))
            } else {
                Ok(json!({"workspace": workspace, "agents": insights.agents}))
            }
        }
        _ => Err(format!("unknown tool {name}")),
    }
}

async fn context_json(app: &AppHandle, context: &UiContext) -> Value {
    let mut selected = Value::Null;
    if let (Some(ws), Some(id)) = (&context.workspace, &context.selected_issue) {
        if let Some(view) = app.state::<WatcherState>().view(ws) {
            if let Some(issue) = view.rows().iter().find(|i| &i.id == id) {
                selected = json!({"id": issue.id, "title": issue.title,
                    "status": issue.status, "assignee": issue.assignee,
                    "priority": issue.priority});
            }
        }
        if selected.is_null() {
            selected = json!({ "id": id });
        }
    }
    json!({
        "workspace": context.workspace,
        "view": context.view,
        "selectedIssue": selected,
    })
}
