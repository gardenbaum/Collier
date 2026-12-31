# Watcher batches

Since wave Collier-Native-01 (epic B) the file watcher sends one event
per reconciliation: `beads-watcher-batch`, typed as `WatcherBatch` in
`src/lib/bindings.ts`. It replaces the older per-issue events
(`beads-issue-created/-updated/-deleted`, `beads-data-reset`,
`beads-store-changed`).

## Rust side

- `src-tauri/src/beads/watch_batch/` (activity diff in `activity.rs`) is pure: `fold(previous, session,
repo_path, read, store_write)` turns a full `bd list` read into the next
  `Snapshot` (rows as `Arc<Issue>`, unchanged rows keep their allocation)
  and at most one `WatcherBatch`.
- Every watcher run has a `session` (unique per process); every batch a
  `revision` that counts up by one. A `baseline` carries the whole list,
  a `delta` the upserts and deleted ids, a `store` batch a write the list
  doesn't show (gates, comment edits).
- A delta that would touch more than half the list (or more than 2000
  rows) is sent as a baseline, but keeps its activity.
- `activity` holds the feed entries, diffed against the watcher's own
  previous snapshot, so optimistic cache writes can't hide a change.
- `categories` say what changed: `rows`, `dependencies`, `labels`,
  `comments`, `store`. A store write that came with row changes is
  explained by them and does not set `store`.
- A failed read sends nothing, keeps its store-write reason and retries
  after 2 s, doubling to 60 s.
- Commands: `watcher_position` (session and revision of the snapshot),
  `watcher_resync` (send the snapshot again as a baseline, no
  bd call) and `watcher_refresh` (one more read, coalesced; false without
  a watcher).
- Writes in flight are part of the stream (`watcher/pending.rs`).
  `bd_update` takes the row the user should see. Rust sends it at once as
  a delta, lays it over every later batch until a read confirms the write,
  sends bd's answer when it arrives and sends the confirmed row again when
  bd refuses the write. A write with an unclear outcome keeps the row
  until the next read settles it. `bd_close`, `bd_reopen` and `bd_unclaim`
  send their answer the same way. These deltas set no category and carry
  no timing. Every batch lists the ids with a write in flight in
  `pending`.

## Frontend

- `src/lib/watcher-sync.ts` owns the order (Native-02, epic C; no React,
  no query cache). `receiveBatch` puts every batch into its workspace's
  queue: it is classified against the last batch **applied** there
  (`classifyBatch`), written, and only then counted as applied. Batches of
  one workspace never overlap, so a baseline that waits on the cache can't
  be overtaken by the delta behind it. Older sessions and replays are
  dropped; a gap or a failed write asks for one `watcherResync`.
- `useBeadsRealtimeSync` listens to the event and passes how a batch is
  written (`applyToCaches`).
- The rows live in the workspace rows store (`src/lib/workspace-rows.ts`),
  not in the query cache. Per workspace it keeps the rows by id, the ids
  in bd's order, the `pending` ids and whether rows have arrived. A plain
  module read through `useSyncExternalStore` (`useWorkspaceRows`), or
  through `getWorkspaceRows` / `getWorkspaceRow` in callbacks. The row
  array is built once per change and keeps its identity until the next.
- Only the sync path writes the store: `applyBatchToRows` (called by
  `useBeadsRealtimeSync`), `seedRows` (the first load, through
  `seedWorkspace` in `watcher-sync.ts`) and `dropWorkspaceRows`
  (`workspace-cache.ts`, for a workspace beyond the limit that no view
  reads). `src/lib/workspace-rows.writers.test.ts` fails when another
  file under `src/` names one of them.
- A baseline replaces the list and keeps the object of every row that did
  not change (`sameIssueRow`). A delta changes the rows it names: it
  replaces updated rows where they are, drops deleted ones and appends
  created ones. The id list is rebuilt only when rows are created,
  deleted or reordered. When appending would not be bd's order (a created
  issue that sorts first, a moved row), the delta carries `order`, every
  id in bd's order, and the list follows it: after any run of deltas the
  list equals a baseline.
- `seedRows` with `cachedAt` fills a workspace from the start cache
  (`useBeadList`, Tempo-01 package 4). Such rows only fill a workspace
  that has none, and the snapshot's `cachedAt` stays set until the real
  seed or the first batch replaces them.
- A delta for a workspace without rows is refused (its rows were dropped,
  or never loaded). `watcher-sync` counts it as not applied and asks for a
  resync; the baseline brings the rows.
- `useBeadList` reads the store and owns the first load: one query per
  workspace (`['beads', 'rows', cwd]`) calls `bd_list(cwd, {})` and seeds
  the store. A batch that arrived while the load ran wins over the seed.
  Once batches feed the workspace, the same query asks the watcher for a
  read (`watcherRefresh`) instead of loading the list, so
  `invalidateQueries({ queryKey: ['beads'] })` after a write costs one
  read request. Without a watcher it loads the list again.
- Dependent views refetch by category (`isStaleAfter`), once per burst
  (100 ms). A title change refetches no gate, remote or worktree view; a
  store batch keeps the broad reload for its workspace. The rows loader
  and the facets are never marked stale by a batch. A delta without any
  category (an edit's optimistic row, bd's answer, a rollback) marks
  nothing stale.
- Edits (`useIssueFieldUpdate`) compute the optimistic row from the store
  (`applyToRow`) and pass it to `bdUpdate`. They never write, defer or
  roll back a list row. They patch the cached detail
  (`['beads', 'show', cwd, id]`), put it back when bd refuses the write,
  take bd's answer unless a later edit of the same issue started, and
  reread it when the write settles. The write is never repeated.
- Window focus (`useBeadsInvalidation`) calls `watcherRefresh` and only
  refetches what the watcher can't see (sync status, worktrees, gates,
  swarms). Without a watcher it refetches the workspace as before.
- Window focus also compares `watcherPosition` (session and revision of
  Rust's snapshot, no bd call) with the last applied batch
  (`reconcilePosition`). A lost last batch has no successor to reveal the
  gap; if the frontend is still behind after 300 ms, it asks for a resync.

## Tests

- Rust: `watch_batch.rs` unit tests (10'000 rows / 500 changes as one
  delta, oversized deltas, activity JSON shape), the refresher tests in
  `watcher/mod.rs`, and the pure diff tests in `watcher/snapshot.rs`.
- Replay: `replay_of_a_fixed_change_trail_matches_the_golden_record` pins
  the batches of a fixed change trail in
  `src-tauri/tests/fixtures/watcher-replay.golden`. A change to event order
  or count fails it; regenerate on purpose with `WATCHER_REPLAY_WRITE=1`.
- Frontend: `src/lib/watcher-sync.test.ts` (order, failed writes, gaps,
  position check), `src/lib/watcher-batch.test.ts`,
  `src/lib/workspace-rows.test.ts` (deltas in place, order, baseline
  identity, pending ids, seeds, bounds),
  `src/hooks/useBeadsRealtimeSync.test.tsx` (one view update for a 500-row
  delta, replays, gaps, optimistic rows, categories).

## Facets and shared counts (Native-01 E05)

The snapshot keeps label, assignee and status counts (`facets::FacetCounts`).
A baseline counts them once; a delta subtracts the old contribution of every
changed or deleted issue and adds the new one, so a single change never
rescans the workspace. A count that drops to 0 removes its entry (the last
issue losing a label removes the label).

`WatcherBatch.facets` carries them with the revision on every baseline and on
every delta that changed them (`None` otherwise). `useBeadsRealtimeSync`
writes them into `['beads', 'facets', cwd]`; `bd_facets` answers the first
read from the snapshot (or one full read without a watcher). TanStack Query's
structural sharing keeps unchanged arrays by reference. The UI sorts the
lists for the user's locale and keeps its own selection; it holds no counter:

- sidebar and editors: `useLabelFacets`, `useAssigneeFacets`;
- workspace rail: `useCachedFacets(path).summary` (cache only, no fetch);
- «All projects», active row: `useFacets(path).summary`. Other rows keep the
  cold summary of D01.
