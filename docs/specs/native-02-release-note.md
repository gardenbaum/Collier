# Release note: Collier-Native-02

Native-02 ("one state") makes Rust the only owner of a workspace's state. The
frontend shows one view that Rust sends as an ordered stream of batches: the
confirmed rows of the last read, with the rows of edits that are not confirmed
yet laid over them. The issue list left the query cache; only the sync path
writes it. The data flow is described in
[docs/developer/data-flow.md](../developer/data-flow.md) and
[docs/developer/rust-architecture.md](../developer/rust-architecture.md).

## What changed

- **Sync correctness.** Priorities cross IPC as numbers only. A delta says where
  new rows go (`order`). On window focus the frontend compares its position with
  the watcher's and asks for a resync when a batch was lost. Samples generated
  from the Rust types are type-checked against the TypeScript bindings on every
  run.
- **Reading without bd.** The unfiltered list and the detail are answered from
  the watcher's snapshot when it is current; Blocked needs one bd process
  instead of two.
- **Two types.** Lists, batches and search results carry `IssueRow`; the detail
  and the answer of a write carry `Issue`. One cannot be passed for the other.
- **Edits.** `bd update` takes the row to show. Rust sends it at once, keeps it
  over every batch until a read confirms the write, shows bd's answer when it
  arrives and gives the confirmed row back when bd refuses. The frontend's own
  bookkeeping for this (`issue-revisions.ts`, `watcher_confirm`) is gone.
- **The list is a store.** A map by id, an ordered id list and the pending ids;
  a delta changes the entries it names.
- **Measuring.** Stages from signal to screen per batch in the diagnostics
  window, Divan benchmarks of the core, and list, detail and Blocked measured
  both ways in the reference run.
- **Smaller start.** Eleven rarely used views load on first use: the main bundle
  went from 933 kB to 819 kB (gzip 284 kB to 253 kB).
- **Rule.** The core under `src-tauri/src/beads/` runs without Tauri; a test
  enforces it. The Rust side stays one crate (decision D1).

## Measured results

Cloud container (Linux x86_64, 4 cores, bd 1.4.2, embedded storage). The machine
was shared with builds and tests; see the
[performance reference](../developer/performance-reference.md) for every number.

| What                                | 1,200 issues       | 10,000 issues       |
| ----------------------------------- | ------------------ | ------------------- |
| Unfiltered list: via bd → snapshot  | 460 ms → 3.3 ms    | 2,924 ms → 36 ms    |
| Detail: via bd → snapshot           | 382 ms → 0.02 ms   | 1,872 ms → 0.02 ms  |
| Blocked: before → now               | 867 ms → 219 ms    | 3,246 ms → 758 ms   |
| List payload over IPC               | 686 KB → 558 KB    | 5.7 MB → 4.7 MB     |
| Warm full read by bd (unchanged)    | 478 ms → 460 ms    | 3,373 ms → 2,924 ms |
| Diff, nothing changed (quiet rerun) | not measured again | 61 ms → 41 ms       |

The read by bd is as slow as before: about three seconds for 10,000 issues.
Nothing in this wave changes that; the differences in that row are noise.

## Known limitations

- A change made outside Collier is on screen after one full read by bd: about
  half a second at 1,200 issues and about three seconds at 10,000.
- The snapshot answers only when it is current. Right after a write, the detail
  comes from bd until the next read is folded.
- The row of an edit appears after one IPC round trip, not in the same frame.
  The detail drawer still updates at once.
- Without a watcher (it could not start), an edit shows in the list only after
  the write settled and the list was read again.
- Ids with a write in flight are known to the store and counted in the
  diagnostics window, but no view marks them yet.
- Signal-to-screen times are collected but have no reference value; that needs
  the desktop app on a fixed machine.
- 50,000 issues were not measured. The reference run accepts the size; seeding
  it takes several hours.
- The end-to-end tests ran on Linux. macOS and Windows are built in CI, not
  driven.
