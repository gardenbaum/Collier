# Collier's MCP server (read only)

Collier can serve what the person sees to agents over MCP (wave 2027
C7). Agents already read and write issues with bd; the server adds the
person's side: which workspace, view and issue are open, what waits
for the person, who works on what.

## Pieces

- `src-tauri/src/beads/mcp.rs`: protocol only, no Tauri types. HTTP
  head parsing, `authorize` (loopback `Host` against DNS rebinding,
  no foreign `Origin`, path `/mcp`, bearer token compared in constant
  time), JSON-RPC routing (`initialize`, `ping`, `tools/list`,
  `tools/call`; notifications get 202), tool list and result format.
- `src-tauri/src/commands/mcp_server.rs`: the tokio listener on
  `127.0.0.1:<port>`, one task per connection, `Connection: close`.
  Tool data comes from the active watcher's snapshot (no bd call) and
  `beads::insights::evaluate`; the UI context is what the frontend
  sends with `mcp_set_context`.
- `src/hooks/useMcpServer.ts`: start/stop from the preferences,
  restart at launch when it was on (`useMcpServerStartup` in `App`),
  context push (`useMcpContext` in `MainWindowContent`).
- `src/components/preferences/panes/McpServerSettings.tsx`: switch,
  port, the `claude mcp add` line.

## Transport

Streamable HTTP with JSON answers only: every POST gets one JSON
response (or 202), GET/DELETE get 405. No sessions, no SSE stream;
the tools are cheap and stateless. The token is 32 random bytes
(`getrandom`) kept in `preferences.json` (`mcp_server.token`), so an
agent config keeps working after a restart.

## Adding a tool

1. Add it to `mcp::tools()` with `readOnlyHint: true`.
2. Answer it in `run_tool` (`commands/mcp_server.rs`) from the
   snapshot. Never start a bd write from here.
3. Extend the tests in `beads/mcp.rs` and the live check.
