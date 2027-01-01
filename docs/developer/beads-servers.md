# Beads servers (bd 1.5)

bd 1.5 can keep a workspace's issues on a server instead of in the
folder: `bd serve` (self-hosted) or a hosted beads service. Collier
supports the three ways bd offers to reach one.

| What                | bd                      | Collier                                                       | Rust                |
| ------------------- | ----------------------- | ------------------------------------------------------------- | ------------------- |
| Connected workspace | `bd connect URL`        | Sync view: `ServerConnectionPanel` / `ConnectToServer`        | `beads/connect.rs`  |
| Personal services   | `bd remote add/login/…` | Connections view: `BeadsServices`                             | `beads/services.rs` |
| Qualified ids       | `bd show //NAME/ID`     | «Open an issue from a service» in `BeadsServices` (read-only) | `bd_show_qualified` |

## Connected workspace

`bd connect` writes `.beads/http_target.json` and sets `backend: http`
in `.beads/metadata.json`; the folder's own database stays and comes
back with `bd disconnect`. Collier always passes `--force` because bd
refuses to connect a folder that has a local database without it.

- `storage.rs` reports `StorageMode::Http` with `http_url`.
- The watcher has no files to watch and no `bd serve` child to start:
  `watcher/poll.rs` asks bd for the newest change
  (`bd list --all --sort updated --limit 1`) every few seconds and
  emits `StoreWrite` when it changes, plus a full read every
  `FULL_READ_EVERY` probes (deletes don't move the newest change).
- bd answers `vc status`, `vc diff`, history, `dolt remote` and events
  with «not supported by the http backend»; the sync commands return
  early for `Http`, and `error-format.ts` maps that text to
  `errors.bd.notOnServer`.
- Server gone: after two failed probes in a row the poll sends
  `beads-server-state` (`{repoPath, reachable: false, error}`), and
  again with `reachable: true` once a probe succeeds; the wait between
  probes doubles up to 16 s. `ServerStateNotice` shows bd's reason in
  words (`explainServerText`: not answering, login refused) above every
  view, and the Sync view's panel re-reads the connection.
- Claims work across clients as locally: bd refuses to reassign another
  actor's live claim (`ClaimHeld`), «Take over» adds `--force`.
- Credentials: bd sends `BEADS_HTTP_TOKEN`, `BEADS_HTTP_TOKEN_COMMAND`
  or the credentials file. `bd_connection` shows which one
  (`bd auth status`) and whether the server answers.

## Personal services and qualified ids

`bd remote` keeps a per-user registry (`~/.config/bd/`), independent of
the workspace. A service name works for `bd connect NAME`, for
`-R NAME` and in qualified ids `//NAME/ID`.

- Login: `bd_service_login` pipes the token to
  `bd remote login NAME --with-token` over stdin
  (`runner::long_lived_bd_command`; the usual runner closes stdin). bd
  stores it in the OS keychain, or in owner-only files when there is
  none. Collier never writes, logs or caches the token.
- `bd remote status NAME --check` exits non-zero when the login is
  refused but still prints JSON on stdout; `bd_service_check` reads it.
- Names follow bd's rule (`services::valid_name`); subcommand names are
  reserved.

## Other repositories

`bd repo add/remove/list/sync` (`beads/repos.rs`, `OtherRepositories`)
keeps other beads folders in `.beads/config.yaml` under
`repos.additional`. `bd repo sync` imports their `issues.jsonl` into
this workspace's database; `bd repo remove` deletes the imported issues
again (`issues_deleted`). bd refuses both on a connected workspace.
`bd repo list` and the `bd remote` reads count as reads in
`runner/commands.rs`, so they don't mark the snapshot stale.

## Testing

- Rust unit tests in `connect.rs`, `services.rs`, `watcher/poll.rs`.
- Ignored round trip `http_poll_reports_a_write_from_another_client`
  (runs in the e2e workflow's sync job) starts `bd serve`, connects a
  second workspace and checks that a write from the first shows up.
- Manual: `bd serve --addr 127.0.0.1:PORT [--auth-token-file F]` in one
  workspace, then connect another one or add it as a service.
