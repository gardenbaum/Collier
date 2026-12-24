# Data flow: from a bd change to a visible row

This page describes the current architecture after the Collier-Native-01 wave. The
historical notes at the end explain older designs you may still meet in old PRs or
comments. They are not current rules.

## Who owns what

| Layer                                                        | Owns                                                                                                                                  |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| bd (CLI, Dolt)                                               | The data. Collier never writes `.beads/` files directly.                                                                              |
| Rust `beads::runner`                                         | Every bd process: shared reads, process pools, timeouts, write locks ([bd process coordination](bd-process-coordination.md)).         |
| Rust `beads::watcher`                                        | When to read, the snapshot, the diff, and one `beads-watcher-batch` per read ([watcher batches](watcher-batches.md)).                 |
| Rust `watch_batch`, `facets`, `insights`, `graph`, `summary` | Activity, facet counts, agent and attention rules, critical path, project counts. They are computed once per snapshot.                |
| React + TanStack Query                                       | Display, interaction, virtualization ([virtual lists](virtual-lists.md)) and local filters ([filter semantics](filter-semantics.md)). |

React never diffs, counts or ranks issues on its own. A filter or sort change never
crosses IPC.

## Worked example: an agent closes an issue

Workspace `~/proj`, embedded storage, the list view is open, and `bd close proj-42` runs
in a terminal.

1. **Signal.** bd rewrites `.beads/last-touched` and a Dolt manifest. The `notify`
   debouncer (250 ms) reports both, and `watcher::signals` turns them into one
   `ChangeSignal::Touched`. In server mode, `watcher::poll` instead sees a moved
   `DOLT_HASHOF_TABLE` hash (2/10/30 s by window state).
2. **Read.** `watcher::refresher` asks for a read. Reads of one watcher never overlap,
   and a burst of signals costs at most two reads. The runner runs
   `bd list --all --json` and shares it with any identical read already in flight.
3. **Fold.** `watcher::snapshot` and `watch_batch::fold` diff the read against the
   snapshot. The diff gives one updated issue. The fold computes the activity
   (`proj-42: status open → closed`), updates the facet counts incrementally, and bumps
   the revision. Activity uses the full issues; the batch carries list rows
   (`IssueRow`) without long texts.
4. **Publish.** One `beads-watcher-batch` event leaves Rust:
   `{ kind: "delta", session, revision: n+1, upserts: [proj-42], activity, categories: { rows: true }, facets }`.
   It only carries facets when the counts changed.
5. **Apply.** `lib/watcher-sync` queues the batch for its workspace: batches are
   applied one at a time, in order, and count as applied only once written. A batch
   from an older session or an old revision is dropped; a gap or a failed write asks
   for a resync. `useBeadsRealtimeSync` writes the one row into the workspace rows
   store (`lib/workspace-rows`), sets `['beads','facets',cwd]`, and records the
   activity. A row with a local edit in flight needs no special care: Rust already
   laid the edited row over the batch and lists its id in `pending`.
6. **Render.** List and board filter the rows of the store locally. Only the windowed rows
   re-render: proj-42 moves to the Closed column, and the sidebar and rail counters
   change because the facets changed.

From signal to visible row, the bd read dominates the time: about 430 ms for 1,200
issues ([performance reference](performance-reference.md)). The diff and the patch take
about 1 ms.

## Reproduce the reference case and a hash-probe failure

```sh
# Reference run (writes target/perf-reference.json)
cd src-tauri
COLLIER_PERF_ISSUES=1200 cargo test --release --test perf_reference -- --ignored --nocapture

# Short endurance run: three load / rest / switch cycles on 1,000 issues
cargo test --test endurance -- --ignored --nocapture

# Hash probe: embedded storage has no `bd sql`; the probe must report
# "unsupported", not a transient failure (C03/C04)
cargo test --test cli_contract table_hashes -- --nocapture

# Server mode with a real Dolt SQL server (needs dolt on PATH)
cargo test --lib server_mode_poll_reports_a_remote_write -- --ignored
```

Unset `BD_SYNC_REMOTE` before any of these in a cloud session, or `bd init` clones the
real tracker.

## Operating limits

- **Agents.** bd has no notion of an agent. An agent is an assignee with work
  `in_progress`. A claim is orphaned after 24 hours untouched (`updated_at`). A running
  process that never updates its issue looks idle.
- **Activity feed.** It comes from watcher diffs and lasts for the session only.
  bd gives no actor, so the feed says what changed, not who changed it. Changes made
  while Collier was closed show up as one baseline, not as single entries.
- **Hash polling.** It only works in server mode. Embedded workspaces rely on file
  signals. A server without `DOLT_HASHOF_TABLE` falls back to a full read every 10 s,
  and the capability is checked again after five minutes at most.
- **Caches.** At most six full workspace datasets stay cached (LRU). Workspaces beyond
  that are read again when you open them.
- **Desktop memory.** The `app-memory` job of `endurance.yml` (Collier-8jw) runs the
  built app under Xvfb, cycles views, opens issues and changes one from the terminal,
  and samples the resident memory of `collier` and its WebKit processes from /proc
  (`tests/e2e/app-memory/`). Growth compares the median of the first and last quarter
  of the samples. A local 2-minute run with the 25-issue fixture (24.12.2026): app
  about 185 MB, WebKit about 460 MB, no growth.

## Historical notes (not current)

- Before Native-01 B, the watcher sent one Tauri event per created, updated or deleted
  issue (`beads-issue-created`, `-updated`, `-deleted`), plus `beads-store-changed` and
  `beads-data-reset`. Those events are gone; one batch per read replaced them.
- Before bd 1.0, issues lived in `.beads/issues.jsonl`. bd 1.4 always stores in Dolt,
  and JSONL is only an export. The watcher still treats a `*.jsonl` write as a signal,
  for exports, but it never reads JSONL for data.
- Server polling used to re-read the full list on every tick. Since P2 it compares table
  hashes first.
- Coverage thresholds and quality gates are described in
  [static analysis](static-analysis.md) and [testing](testing.md). Numbers in older
  PR descriptions may be out of date.
