# Release note: Collier-Native-01

The Native-01 wave moved business logic from React to Rust. Rust now owns the snapshot
and diff, batched watcher events, activity, the graph and critical path, the agent and
attention rules, facets and project counts, process coordination, error handling with
adaptive polling, and the perf measurements. React keeps display, interaction,
virtualization and instant local filters. A filter or sort change starts no bd process
and sends no IPC. The full data flow is described in
[docs/developer/data-flow.md](../developer/data-flow.md).

## Measured results

Measured in a cloud container (Linux x86_64, bd 1.4.0, embedded storage) unless noted.
Hardware-dependent times only compare on comparable runners.

| What                                                  | Result                                                                                                      | Source                                                         |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Warm full read, 1,200 issues                          | p50 428 ms, p95 483 ms                                                                                      | [performance reference](../developer/performance-reference.md) |
| Diff, 500 changes in 1,200 issues                     | p50 1.0 ms                                                                                                  | same                                                           |
| IPC payload, 1,200 issues with long Markdown          | 12.3 MB → 0.49 MB (list rows)                                                                               | E04, same                                                      |
| Local filter + board, 10,000 issues                   | p50 1.1 ms, p95 2.5 ms                                                                                      | [filter semantics](../developer/filter-semantics.md)           |
| Endurance short run, 1,000 issues, 3 cycles, burst 20 | load p50 315 ms, idle read p50 321 ms, switch A→B→A p50 483 ms; RSS 20.5 → 21.9 MB; 0 leftover bd processes | `tests/endurance.rs` (local run)                               |
| Endurance long run, 10,000 issues, 60 min, burst 500  | see the `endurance` workflow run linked in the release PR                                                   | `.github/workflows/endurance.yml`                              |

## Known limitations

- Agents are assignees with work in progress. bd has no agent notion and no actor in
  its changes, so a running agent that never updates its issue looks idle. A claim
  counts as orphaned after 24 hours without an update.
- The activity feed lasts for the session only. Changes made while Collier was closed
  arrive as one baseline.
- Hash polling needs server mode with `DOLT_HASHOF_TABLE`. Without it, Collier reads
  every 10 s and checks the capability again every 5 minutes. Embedded storage relies
  on file signals.
- App and WebView memory are not measured in CI. Endurance reports mark them as open.
- The F03 desktop scenario and the stress run (ten repetitions) run in CI under Xvfb.
  In the cloud development container the WebKit webview did not load the app
  (`about:blank`), so they were not run locally.

## Fallback

- The **Refresh** action, or the `watcher_refresh` command, forces a full read. A
  revision gap triggers `watcher_resync`, which resends the snapshot without a bd call.
- If the watcher misbehaves in a workspace, switching to another workspace and back
  starts a new watcher session; batches from the old session are ignored.
- Rolling back to the previous release (v0.2.x) is safe: Native-01 changed no data
  format in `.beads/`, and bd stays the only writer.

## Epics and their evidence

| Epic                                                    | PRs                         | Evidence                                                                                                                                                  |
| ------------------------------------------------------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A: snapshot, diff, process coordination                 | #312, #314                  | `perf_reference.rs`, `full_list.rs`, `blocked.rs`, [bd process coordination](../developer/bd-process-coordination.md)                                     |
| B: batched watcher events                               | #315                        | `watch_batch.rs` tests, `useBeadsRealtimeSync` tests, [watcher batches](../developer/watcher-batches.md)                                                  |
| C: activity, graph, agents in Rust                      | #316                        | `graph.rs`, `insights.rs` tests, `remote_poll.rs` simulated-time tests                                                                                    |
| D: counts, errors, polling, memory                      | #317, #318                  | `summary.rs` tests, LRU and write-sequence tests in Vitest                                                                                                |
| E: virtualization, rows, facets, filters                | #319–#322                   | `m6-perf-large-backlog` E2E, `facets.rs` tests, `filter-parity` fixture (Rust + Vitest)                                                                   |
| F: watcher split, contracts, scenarios, endurance, docs | #322 and the F01/F03–F05 PR | `watcher-replay.golden`, `cli_contract.rs`, bindings drift test, `bd matrix`, `f03-concurrent-edits` E2E + `e2e stress`, `endurance.rs` + `endurance.yml` |
