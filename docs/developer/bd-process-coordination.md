# bd process coordination (Native-01 Epic C)

How Collier runs `bd` so that many views, the watcher and the server
poll don't start a process each.

## Shared reads (`beads/read_share.rs`)

- A read is shared when the canonical workspace, the argv and the
  workspace's _generation_ match a read that is still running. 20
  identical reads start one process; every caller gets the same answer
  (or the same error, which is never kept).
- The generation goes up before and after every write, on every network
  call (sync, pull, push) and on every watcher change signal. A read
  that started before a write is never handed to a caller after it.
- Two bounded pools: 4 slots for interactive reads (`run_bd`), 2 for
  background work (`run_bd_background`: watcher reads, hash probes).
  Background work can't take interactive slots.
- When the last waiter goes away (query cancelled), the process is
  aborted. Diagnostics show the number of shared reads.

## Server poll (`beads/remote_poll.rs`, `HashPoller`)

- Probes `dolt_hashof_table` over the tracked tables. If bd or the
  server lacks a table, it narrows the set; if probing is unsupported,
  it falls back to a full read every 10 s and checks the capability
  again every 5 min.
- Failures back off 2, 4, 8 … 60 s. Hashes count as seen only after a
  read that _started after_ the probe succeeded, so a failed read is
  retried on the next tick.

## Lifetimes

- `WatcherHandle` drop stops its refresher (stop `Notify`): a pending
  read or retry sleep ends at once, so fast workspace switches leave only
  the active watcher.
- The per-workspace write-lock table drops an entry as soon as no owner
  or waiter holds it.

## Writes with an unknown outcome (C06)

- A write that timed out or answered with unparsable success output is
  `BdError::WriteUnclear { repo_path, reason }`. It may have committed,
  so it is never retried (`mutations.retry: 0`).
- The global `MutationCache.onError` (`src/lib/write-outcome.ts`)
  reconciles the workspace (watcher read, else refetch) and shows a
  warning with "Check now". Rust keeps the optimistic row of a field
  edit until the next read settles it.
- A bulk command that fails after several ids shows that some issues
  may already have changed.

## Watcher view and workspace summaries (Epic D)

- `WatcherState::view(repo_path)` hands out the active watcher's last
  confirmed snapshot as an `Arc` (rows are `Arc<Issue>`, shared between
  revisions). Evaluations compute outside every lock; the old revision
  is freed when its last reader drops it. No view for another
  workspace, before the first read, after a stop or after a failed read.
- `WatcherState::current(repo_path)` hands out the snapshot once it is
  current (Native-02 B1): read at the workspace's read-share generation
  of the call or later, so it holds every Collier write and change signal
  known then. It answers at once when no write or signal came since the
  snapshot's read, joins a read in flight or queued that covers the call,
  and asks for one read otherwise. `None` without a watcher or when that
  read fails.
- `bd_list(cwd, filters)` with no filter and no limit is answered from
  `current` (no bd process of its own); filtered lists, and workspaces
  without a watcher, ask bd. In server mode a remote change is known
  only after the hash poll saw it, so the list can trail the remote by
  one poll interval, as the watcher batches do.
- `WatcherState::current_now(repo_path)` is `current` without waiting:
  the snapshot if it is current right now, else `None`. For answers one
  cheap bd call gives as well.
- `bd_show(cwd, id)` returns the snapshot's issue (`Snapshot::detail`:
  long texts and dependencies included) while the snapshot is current,
  so browsing details starts no bd process (Native-02 B3). After a write
  or change signal, and for an id the list doesn't hold (a gate), it runs
  `bd show`. `tests/detail_parity.rs` compares both answers for every
  fixture issue; they may differ only in `dependents` and
  `dependent_count`, which the detail view doesn't read from there.
- `bd_blocked(cwd)` takes its rows from `current` and asks bd only for
  the dependency-blocked ids (`bd blocked`), one small call instead of a
  second full list (Native-02 B2). `tests/blocked.rs` reads the set both
  ways and requires them to agree. `bd_ready` stays with bd: readiness
  is bd's own rule.
- `bd_workspace_summary(cwd)` returns status counts only
  (`WorkspaceSummary`). Sources: the watcher view (no bd call), else
  `bd count --by-status --exclude-type gate --json` (gates are excluded
  because `bd list --all` hides them), else the full list reduced to
  `status` for an older bd. At most 3 cold summaries run at once; an
  unreachable workspace is an error, never zeros.
- «All projects» shows the active workspace's counts from its dataset
  and a summary for every other one, with the time it was taken and a
  Refresh button. No issue list of an inactive workspace is loaded.

## Bounded memory (D03)

- `installWorkspacePruning` re-applies the six-workspace limit when a
  workspace query loses its last observer (e.g. after «All projects»
  closes). Summaries don't count and are never pruned.
- The rows store (`workspace-rows`) drops the rows of a workspace
  beyond the limit together with its queries, unless a view reads them.
  Diagnostics count the rows in the store and the ids with a write in
  flight (the batches' `pending`).
- `useIssueFieldUpdate` keeps its per-issue sequence only while a write
  to the issue runs.
- Activity feeds: 300 entries per workspace, 10 workspaces.

## Agent and attention rules, critical path (D04, D05)

- `bd_agent_insights(cwd, request)` evaluates the rules of the Agents
  view and «Braucht dich» (`beads/insights.rs`) on the watcher view
  (no bd call; one full read without a watcher). The request carries
  the `bd ready` ids, the time, the orphan and blocked thresholds; the
  answer carries ids only, which the frontend resolves against its
  dataset. The sidebar counter asks without ready ids; its attention
  part is identical to the view's. Thresholds count when reached
  exactly; `updated_at` falls back to `created_at`; a future timestamp
  counts as now. An assignee without in-progress work is no agent.
- `bd_graph` builds the graph from the watcher view when it can and
  adds `criticalPath` (`graph::critical_path`: iterative, deterministic
  ties, cycles and closed or non-blocker edges excluded; 10'000-issue
  chain in ~10 ms). Focus and "hide closed" stay local filters in the
  frontend (no IPC per click); the view shows the visible part of the
  path. Layout stays in the ELK layout worker.
