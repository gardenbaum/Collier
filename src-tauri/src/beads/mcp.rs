//! Collier as a read-only MCP server for agents (wave 2027 C7).
//!
//! Agents already read and write issues through bd. What they cannot
//! see is the person's side: which workspace and issue the person has
//! open in Collier, and what waits for them («Braucht dich»). The
//! server answers those questions over MCP's Streamable HTTP
//! transport (JSON responses only, no SSE stream) on loopback.
//!
//! This module holds the protocol: HTTP head parsing, the access
//! checks (loopback `Host`, no foreign `Origin`, bearer token) and
//! JSON-RPC routing. The listener and the data live in
//! `commands::mcp_server`.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use specta::Type;

/// Protocol versions this server speaks; the client's wins when listed.
pub const PROTOCOL_VERSIONS: [&str; 3] = ["2025-11-25", "2025-06-18", "2025-03-26"];
/// Largest request body accepted.
pub const MAX_BODY: usize = 1024 * 1024;

/// What the person has open in Collier, pushed by the frontend.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UiContext {
    pub workspace: Option<String>,
    pub view: Option<String>,
    pub selected_issue: Option<String>,
}

/// The parsed head of an HTTP request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Head {
    pub method: String,
    pub path: String,
    /// Lower-case names.
    pub headers: Vec<(String, String)>,
}

impl Head {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(n, _)| n == name)
            .map(|(_, v)| v.as_str())
    }

    pub fn content_length(&self) -> usize {
        self.header("content-length")
            .and_then(|v| v.trim().parse().ok())
            .unwrap_or(0)
    }
}

/// Parse the request head (up to the blank line). `None` if malformed.
pub fn parse_head(raw: &str) -> Option<Head> {
    let mut lines = raw.split("\r\n");
    let mut first = lines.next()?.split(' ');
    let method = first.next()?.to_owned();
    let path = first.next()?.to_owned();
    first.next().filter(|v| v.starts_with("HTTP/"))?;
    let mut headers = Vec::new();
    for line in lines {
        if line.is_empty() {
            break;
        }
        let (name, value) = line.split_once(':')?;
        headers.push((name.trim().to_ascii_lowercase(), value.trim().to_owned()));
    }
    Some(Head {
        method,
        path,
        headers,
    })
}

/// Why a request was refused: status and message.
pub type Refusal = (u16, &'static str);

/// Loopback `Host` only (DNS rebinding), no `Origin` other than a
/// loopback one (a web page), the bearer token, the `/mcp` path.
pub fn authorize(head: &Head, token: &str, port: u16) -> Result<(), Refusal> {
    let hosts = [
        format!("127.0.0.1:{port}"),
        format!("localhost:{port}"),
        format!("[::1]:{port}"),
    ];
    if !head
        .header("host")
        .is_some_and(|h| hosts.iter().any(|ok| ok == h))
    {
        return Err((403, "host not allowed"));
    }
    if let Some(origin) = head.header("origin") {
        let local = ["http://127.0.0.1", "http://localhost", "http://[::1]"]
            .iter()
            .any(|p| origin == *p || origin.starts_with(&format!("{p}:")));
        if !local {
            return Err((403, "origin not allowed"));
        }
    }
    if head.path.split('?').next() != Some("/mcp") {
        return Err((404, "not found"));
    }
    let bearer = head
        .header("authorization")
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(str::trim);
    if token.is_empty() || !constant_time_eq(bearer.unwrap_or(""), token) {
        return Err((401, "missing or wrong token"));
    }
    Ok(())
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.bytes()
        .zip(b.bytes())
        .fold(0u8, |acc, (x, y)| acc | (x ^ y))
        == 0
}

/// An HTTP response.
pub fn response(status: u16, content_type: &str, body: &str) -> Vec<u8> {
    let reason = match status {
        200 => "OK",
        202 => "Accepted",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        413 => "Payload Too Large",
        _ => "Error",
    };
    let mut out = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n",
        body.len()
    );
    if status == 401 {
        out.push_str("WWW-Authenticate: Bearer\r\n");
    }
    if status == 405 {
        out.push_str("Allow: POST\r\n");
    }
    out.push_str("\r\n");
    out.push_str(body);
    out.into_bytes()
}

/// The tools, as `tools/list` lists them.
pub fn tools() -> Value {
    let no_args = json!({"type": "object", "properties": {}, "additionalProperties": false});
    json!([
        {
            "name": "collier_context",
            "title": "What the person has open",
            "description": "The workspace, view and issue the person has open in Collier right now. Use it to know which issue 'this' refers to.",
            "inputSchema": no_args,
            "annotations": {"readOnlyHint": true, "openWorldHint": false}
        },
        {
            "name": "collier_attention",
            "title": "What waits for the person",
            "description": "Issues in the open workspace that need the person: questions agents asked (label human), overdue issues, issues blocked for long, orphaned claims. Oldest first within each kind.",
            "inputSchema": no_args,
            "annotations": {"readOnlyHint": true, "openWorldHint": false}
        },
        {
            "name": "collier_agents",
            "title": "Who works on what",
            "description": "Work in progress in the open workspace per assignee, with lease state, and what each one has ready next.",
            "inputSchema": no_args,
            "annotations": {"readOnlyHint": true, "openWorldHint": false}
        },
        {
            "name": "collier_issue",
            "title": "One issue",
            "description": "One issue of the open workspace as Collier holds it (all fields, labels, dependencies).",
            "inputSchema": {
                "type": "object",
                "properties": {"id": {"type": "string", "description": "Issue id, e.g. ws-12"}},
                "required": ["id"],
                "additionalProperties": false
            },
            "annotations": {"readOnlyHint": true, "openWorldHint": false}
        }
    ])
}

/// What to do with one JSON-RPC message.
#[derive(Debug, Clone, PartialEq)]
pub enum Route {
    /// Answer at once.
    Reply(Value),
    /// A notification or a response: HTTP 202, no body.
    Accepted,
    /// Run a tool and answer with [`tool_result`].
    Tool {
        id: Value,
        name: String,
        args: Value,
    },
}

fn rpc_result(id: &Value, result: Value) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "result": result})
}

pub fn rpc_error(id: &Value, code: i64, message: &str) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": message}})
}

/// Route one parsed JSON-RPC message.
pub fn route(message: &Value, version: &str) -> Route {
    let Some(method) = message.get("method").and_then(Value::as_str) else {
        // A response to something we never sent, or garbage.
        return if message.get("id").is_some() && message.get("result").is_some() {
            Route::Accepted
        } else {
            Route::Reply(rpc_error(&Value::Null, -32600, "invalid request"))
        };
    };
    let Some(id) = message.get("id").cloned() else {
        return Route::Accepted;
    };
    let params = message.get("params").cloned().unwrap_or(Value::Null);
    match method {
        "initialize" => {
            let asked = params
                .get("protocolVersion")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let chosen = PROTOCOL_VERSIONS
                .iter()
                .find(|v| **v == asked)
                .copied()
                .unwrap_or(PROTOCOL_VERSIONS[0]);
            Route::Reply(rpc_result(
                &id,
                json!({
                    "protocolVersion": chosen,
                    "capabilities": {"tools": {"listChanged": false}},
                    "serverInfo": {"name": "collier", "title": "Collier", "version": version},
                    "instructions": "Read-only view of what the person sees in Collier, the desktop app for Beads (bd). Use bd itself to change issues."
                }),
            ))
        }
        "ping" => Route::Reply(rpc_result(&id, json!({}))),
        "tools/list" => Route::Reply(rpc_result(&id, json!({"tools": tools()}))),
        "tools/call" => {
            let name = params
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let known = tools()
                .as_array()
                .is_some_and(|t| t.iter().any(|tool| tool["name"] == name));
            if !known {
                return Route::Reply(rpc_error(&id, -32602, "unknown tool"));
            }
            Route::Tool {
                id,
                name: name.to_owned(),
                args: params.get("arguments").cloned().unwrap_or(json!({})),
            }
        }
        _ => Route::Reply(rpc_error(&id, -32601, "method not found")),
    }
}

/// The answer to a tool call: the data as JSON text and structured,
/// or a tool error the agent can read.
pub fn tool_result(id: &Value, outcome: Result<Value, String>) -> Value {
    match outcome {
        Ok(data) => {
            let text = serde_json::to_string_pretty(&data).unwrap_or_default();
            let structured = if data.is_object() {
                data
            } else {
                json!({ "items": data })
            };
            rpc_result(
                id,
                json!({
                    "content": [{"type": "text", "text": text}],
                    "structuredContent": structured,
                    "isError": false
                }),
            )
        }
        Err(message) => rpc_result(
            id,
            json!({"content": [{"type": "text", "text": message}], "isError": true}),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn head(raw: &str) -> Head {
        parse_head(raw).expect("head")
    }

    const OK: &str = "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:4100\r\nAuthorization: Bearer secret\r\nContent-Length: 12\r\n\r\n";

    #[test]
    fn parses_the_head() {
        let h = head(OK);
        assert_eq!(h.method, "POST");
        assert_eq!(h.path, "/mcp");
        assert_eq!(h.content_length(), 12);
        assert_eq!(h.header("host"), Some("127.0.0.1:4100"));
        assert!(parse_head("garbage").is_none());
        assert!(parse_head("GET / FTP/1\r\n\r\n").is_none());
    }

    #[test]
    fn checks_host_origin_path_and_token() {
        assert!(authorize(&head(OK), "secret", 4100).is_ok());
        assert_eq!(
            authorize(&head(OK), "other", 4100),
            Err((401, "missing or wrong token"))
        );
        assert_eq!(authorize(&head(OK), "", 4100).unwrap_err().0, 401);
        let rebound = OK.replace("127.0.0.1:4100", "evil.example:4100");
        assert_eq!(
            authorize(&head(&rebound), "secret", 4100).unwrap_err().0,
            403
        );
        let page = OK.replace("Host:", "Origin: https://evil.example\r\nHost:");
        assert_eq!(authorize(&head(&page), "secret", 4100).unwrap_err().0, 403);
        let local_page = OK.replace("Host:", "Origin: http://localhost:3000\r\nHost:");
        assert!(authorize(&head(&local_page), "secret", 4100).is_ok());
        let other_path = OK.replace("/mcp", "/admin");
        assert_eq!(
            authorize(&head(&other_path), "secret", 4100).unwrap_err().0,
            404
        );
    }

    #[test]
    fn initializes_with_the_clients_version() {
        let init = json!({"jsonrpc": "2.0", "id": 1, "method": "initialize",
            "params": {"protocolVersion": "2025-06-18"}});
        let Route::Reply(reply) = route(&init, "0.7.6") else {
            panic!("reply")
        };
        assert_eq!(reply["result"]["protocolVersion"], "2025-06-18");
        assert_eq!(reply["result"]["serverInfo"]["version"], "0.7.6");
        let old = json!({"jsonrpc": "2.0", "id": 2, "method": "initialize",
            "params": {"protocolVersion": "2020-01-01"}});
        let Route::Reply(reply) = route(&old, "x") else {
            panic!("reply")
        };
        assert_eq!(reply["result"]["protocolVersion"], PROTOCOL_VERSIONS[0]);
    }

    #[test]
    fn routes_notifications_lists_and_calls() {
        let note = json!({"jsonrpc": "2.0", "method": "notifications/initialized"});
        assert_eq!(route(&note, "x"), Route::Accepted);
        let list = json!({"jsonrpc": "2.0", "id": 3, "method": "tools/list"});
        let Route::Reply(reply) = route(&list, "x") else {
            panic!("reply")
        };
        assert_eq!(reply["result"]["tools"].as_array().map(Vec::len), Some(4));
        let call = json!({"jsonrpc": "2.0", "id": 4, "method": "tools/call",
            "params": {"name": "collier_issue", "arguments": {"id": "ws-1"}}});
        assert_eq!(
            route(&call, "x"),
            Route::Tool {
                id: json!(4),
                name: "collier_issue".into(),
                args: json!({"id": "ws-1"})
            }
        );
        let unknown = json!({"jsonrpc": "2.0", "id": 5, "method": "tools/call",
            "params": {"name": "rm_rf"}});
        let Route::Reply(reply) = route(&unknown, "x") else {
            panic!("reply")
        };
        assert_eq!(reply["error"]["code"], -32602);
        let other = json!({"jsonrpc": "2.0", "id": 6, "method": "resources/list"});
        let Route::Reply(reply) = route(&other, "x") else {
            panic!("reply")
        };
        assert_eq!(reply["error"]["code"], -32601);
        assert!(matches!(route(&json!({"x": 1}), "x"), Route::Reply(_)));
    }

    #[test]
    fn formats_tool_results_and_responses() {
        let ok = tool_result(&json!(1), Ok(json!([1, 2])));
        assert_eq!(ok["result"]["structuredContent"]["items"], json!([1, 2]));
        assert_eq!(ok["result"]["isError"], false);
        let err = tool_result(&json!(1), Err("no workspace".into()));
        assert_eq!(err["result"]["isError"], true);
        let bytes = response(401, "text/plain", "no");
        let text = String::from_utf8(bytes).expect("utf8");
        assert!(text.starts_with("HTTP/1.1 401 Unauthorized\r\n"));
        assert!(text.contains("WWW-Authenticate: Bearer"));
        assert!(text.ends_with("\r\n\r\nno"));
    }
}
