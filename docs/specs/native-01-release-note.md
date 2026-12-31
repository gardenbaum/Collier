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

| What                                                  | Result                                                                                                                                                                                                                                                                            | Source                                                                                                            |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Warm full read, 1,200 issues                          | p50 428 ms, p95 483 ms                                                                                                                                                                                                                                                            | [performance reference](../developer/performance-reference.md)                                                    |
| Diff, 500 changes in 1,200 issues                     | p50 1.0 ms                                                                                                                                                                                                                                                                        | same                                                                                                              |
| IPC payload, 1,200 issues with long Markdown          | 12.3 MB → 0.49 MB (list rows)                                                                                                                                                                                                                                                     | E04, same                                                                                                         |
| Local filter + board, 10,000 issues                   | p50 1.1 ms, p95 2.5 ms                                                                                                                                                                                                                                                            | [filter semantics](../developer/filter-semantics.md)                                                              |
| Reference on the same runner, 10,000 issues           | warm full read p50 1,251 ms, p95 1,319 ms; diff of 500 changes p50 13.9 ms; seeding 22 min                                                                                                                                                                                        | same run, baseline step                                                                                           |
| Endurance short run, 1,000 issues, 3 cycles, burst 20 | load p50 315 ms, idle read p50 321 ms, switch A→B→A p50 483 ms; RSS 20.5 → 21.9 MB; 0 leftover bd processes                                                                                                                                                                       | `tests/endurance.rs` (local run)                                                                                  |
| Endurance long run, 10,000 issues, 60 min, burst 500  | 113 cycles; load p50 1,698 / p95 1,953 ms, idle read p50 1,670 / p95 1,943 ms, switch A→B→A p50 1,799 / p95 2,047 ms (read + diff); test-process RSS 112 → 130 MB, flat after the first quarter (+24 kB over the last 85 cycles); 0 leftover bd processes; every burst diff exact | [run 49965708651](https://github.com/gardenbaum/Collier/actions/runs/49965708651) (GitHub runner, commit 5a9e4cd) |

## Known limitations

- Agents are assignees with work in progress. bd has no agent notion and no actor in
  its changes, so a running agent that never updates its issue looks idle. A claim
  counts as orphaned after 24 hours without an update.
- The activity feed lasts for the session only. Changes made while Collier was closed
  arrive as one baseline.
- Hash polling needs server mode with `DOLT_HASHOF_TABLE`. Without it, Collier reads
  every 10 s and checks the capability again every 5 minutes. Embedded storage relies
  on file signals.
- App and WebView memory are not measured in CI. Endurance reports mark them as open
  (follow-up Collier-8jw).
- In the long run, the idle read was 33 % slower than the reference read on the same
  runner (1,670 vs 1,251 ms p50), so the report sets its remeasure flag. Max and p95
  stay close, so there is no runaway drift.
- Cause (Collier-qtc, 23.12.2026): the read time follows the size of bd's embedded
  Dolt store, which keeps every written chunk until a garbage collection. Embedded
  mode has no automatic GC. Local measurement with bd 1.4.2 and 2,000 issues:
  - fresh fixture: store 146 MB, warm read p50 570 ms;
  - after 60 import cycles of 100 issues: store 222 MB, warm read about 660 ms
    (+17 %); a 20 s pause before the read changed nothing beyond noise;
  - after `bd gc --skip-decay`: store 15 MB (3 MB on the fresh fixture), warm read
    p50 273–278 ms, about half the fresh value.

  The endurance workspace took 56,500 updates while the reference workspace was
  fresh, so the 33 % is the larger store, not Collier. The reports now record the
  store size (`warm.store_mb` in the reference, `store_mb` per cycle in the endurance
  run), the idle read per cycle and its trend (first vs. last 20 cycles). `bd gc`
  also squashes Dolt commits older than 30 days, so Collier does not run it on its
  own.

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

| Epic                                                    | PRs              | Evidence                                                                                                                                                  |
| ------------------------------------------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A: snapshot, diff, process coordination                 | #312, #314       | `perf_reference.rs`, `full_list.rs`, `blocked.rs`, [bd process coordination](../developer/bd-process-coordination.md)                                     |
| B: batched watcher events                               | #315             | `watch_batch.rs` tests, `useBeadsRealtimeSync` tests, [watcher batches](../developer/watcher-batches.md)                                                  |
| C: activity, graph, agents in Rust                      | #316             | `graph.rs`, `insights.rs` tests, `remote_poll.rs` simulated-time tests                                                                                    |
| D: counts, errors, polling, memory                      | #317, #318       | `summary.rs` tests, LRU and write-sequence tests in Vitest                                                                                                |
| E: virtualization, rows, facets, filters                | #319–#322        | `m6-perf-large-backlog` E2E, `facets.rs` tests, `filter-parity` fixture (Rust + Vitest)                                                                   |
| F: watcher split, contracts, scenarios, endurance, docs | #322, #323, #324 | `watcher-replay.golden`, `cli_contract.rs`, bindings drift test, `bd matrix`, `f03-concurrent-edits` E2E + `e2e stress`, `endurance.rs` + `endurance.yml` |
