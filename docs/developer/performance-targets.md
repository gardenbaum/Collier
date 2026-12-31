# Performance targets

The binding targets for Collier (Tempo-02 package 0, Collier-lj0.1). They come
from §19 of the architecture review and were made binding for **10,000 issues**
(decision Collier-3jg.21, 24.12.2026). 50,000 issues is a measuring point: its
numbers are recorded, a miss there is not a failure, except where a test can run
it cheaply on generated rows.

Each target says where it is checked. "Gate" means a test fails when the target
is missed; everything else is measured and written down, and the package that
will gate it is named.

| #   | Target                                      | Limit             | Checked by                                                                                 | Now (cloud, 10k unless noted)                                                  | State              |
| --- | ------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ | ------------------ |
| 1   | Warm start to a usable window               | < 500 ms          | live run (start spec, Tempo-02 package 1)                                                  | page ready 100–190 ms (debug build, Xvfb)                                      | met (page)         |
| 2   | Cold start with a saved snapshot, first row | < 1 s             | live run (start spec, Tempo-02 package 1)                                                  | 1.3–1.6 s; confirmed 2.4–3.0 s, one bd read                                    | open (debug build) |
| 3   | Switch between loaded views                 | < 50 ms           | gate: `perf_reference` targets; live run (views spec, Tempo-02 package 2)                  | list 36 ms; Ready 41–44 ms, Blocked 41–51 ms                                   | met                |
| 4   | Filter change at 10,000 issues              | < 10 ms           | gate: `src/lib/performance-targets.test.ts`                                                | p50 0.9 ms                                                                     | met                |
| 5   | Filter change at 50,000 issues              | < 50 ms           | gate: `src/lib/performance-targets.test.ts`                                                | p50 6.9 ms                                                                     | met                |
| 6   | Optimistic feedback of an edit              | < 50 ms           | live run only (one IPC round trip, see the Native-02 release note)                         | not measured as a number                                                       | open               |
| 7   | Taking one delta over at 10,000 issues      | < 5 ms            | gate: `src/lib/performance-targets.test.ts` (rows store and row array)                     | p50 0.3 ms; with React render 14 ms (Work-01)                                  | met (store)        |
| 8   | Taking one delta over at 50,000 issues      | < 15 ms           | gate: `src/lib/performance-targets.test.ts`                                                | p50 4.0 ms                                                                     | met (store)        |
| 9   | Workspace switch with a warm cache          | < 100 ms          | –                                                                                          | not measured (tab switch 72 ms, half 37 ms)                                    | open, package 1    |
| 10  | Scrolling                                   | steady 60 fps     | –                                                                                          | not measured                                                                   | open               |
| 11  | Idle CPU of app and WebView                 | < 0.5 % of a core | gate: app run in `endurance.yml` (`tests/e2e/app-memory`), 10,000 issues                   | 0.31 % over 120 s (30.12.2026)                                                 | met                |
| 12  | bd processes on a filter or sort change     | 0                 | gate: `IssueListView.test.tsx` («filter and sort changes start no bd process»)             | 0                                                                              | met                |
| 13  | bd processes on a view switch               | 0                 | gate: `ready_parity.rs` (bd matrix) keeps the snapshot model equal to bd                   | 0 after the first check per workspace and session                              | met                |
| 14  | Lasting loss after a lost watcher event     | none              | gate: resync on focus and on a revision gap (`watcher-sync`, `useBeadsRealtimeSync` tests) | none                                                                           | met                |
| 15  | Uncontrolled memory growth                  | none              | gate: `endurance.rs` (core, at most double) and the app run (app + WebView, < 25 % growth) | core 134 → 134 MB over 60 min; app and WebView +2.7 % over 30 min (30.12.2026) | met                |
| 16  | Pan or zoom of the graph at 10,000 issues   | < 16 ms a frame   | unit: `visibleGraph` tests; live run (graph spec, Tempo-02 package 4)                      | 27–35 ms, the same as a graph of 60 issues (Xvfb)                              | open (Xvfb floor)  |

## Start without a jam (Tempo-02 package 1)

At 10,000 issues a start used to run two or three full `bd list` reads one
after the other, and the list was confirmed after 2.5–5.8 s. Three causes, each
with a test:

- The watcher's own first read rewrote the embedded manifest, which the watcher
  had not seen yet and took for a change. It now records the manifests before
  the first read (`prime_manifests`).
- Window focus during the first read asked for a second one. A refresh while a
  read started at most 2 s ago is covered by that read (`Refresher::refresh`).
- Facets, insights, the graph, summary and reports asked before the watcher was
  attached and read the whole list on their own. The watcher is now attached in
  a layout effect, before the children's queries start, and these commands wait
  for the watcher's running read (`view_or_next_read`).

Now every start reads once (six of six runs), and the list is confirmed after
2.4–3.0 s, which is one bd read. The first row comes from the start cache, at
1.3–1.6 s in a debug build under Xvfb; the release build is faster, and the
cloud's bd read alone takes 1.1–2.9 s.

## Ready and Blocked without bd (Tempo-02 package 2)

Ready and Blocked come from the watcher's snapshot (`beads/ready_model.rs`),
which rebuilds bd's `is_blocked` rule from the dependency rows `bd list`
prints: an open `blocks` or `conditional-blocks` target blocks, and a blocked
parent darkens its children unless it blocks only on its own subtree. The first
switch per workspace and app session still asks bd and compares; from then on
the snapshot answers. A mismatch hands the workspace back to bd for the session
and counts `ready-model-mismatch` in the diagnostics window. What the snapshot
cannot decide (a `waits-for` gate, a custom status or type) always goes to bd.

At 10,000 issues the first switch took 527 ms (Ready) and 314 ms (Blocked)
with bd, every later one 41–51 ms. `src-tauri/tests/ready_parity.rs` compares
the model with `bd ready` and `bd blocked` on a fixed matrix and on random
workspaces (seeds 1–12 green with bd 1.4.2); the bd matrix runs it for the
oldest, the pinned and the latest bd.

## Server mode reads only what changed (Tempo-02 package 3)

In Dolt server mode the watcher polls the table hashes. When only one table
moved since the last confirmed read, it reads only what that table can change
(`beads/watcher/targeted.rs`) instead of the whole list:

- only `comments`: the comment count per issue (`bd --readonly sql`);
- only `issues`: the issues updated since shortly before the last read, plus
  the count. A count that doesn't add up (a deletion) reads the whole list in
  the same pass.

Anything else, a workspace under 2,000 issues and the periodic full read every
60 s still read the whole list. The diagnostics window counts the targeted
reads.

At 10,000 issues (dolt 2.9.1, bd 1.4.2, four rounds each): a comment took
89–97 ms of bd time and an issue edit 134–143 ms, against 729–871 ms for the
full read a label change still needs. That is 80–88 % less read work per
remote change; the time until the row shows it fell from 1.8–2.0 s to
0.5–1.3 s, most of which is the 2 s poll interval.

## The graph at 10,000 issues (Tempo-02 package 4)

With every node in the SVG, panning or zooming a graph of 10,000 issues (7,500
`blocks` links) took 680–870 ms a frame in WebKitGTK. The graph now draws only
the nodes and links that touch the view, plus one card of margin
(`visibleGraph` in `depGraphLayout.ts`), once a graph has more than 300 nodes.
Below a zoom of 0.45 a large graph draws its cards without text and icon. The
open or focused issue is always drawn.

| 10,000 issues, Xvfb, debug build | Before        | After                 |
| -------------------------------- | ------------- | --------------------- |
| Zoom 0.2 (whole graph), drawn    | 10,000 nodes  | 280 nodes, no text    |
| Zoom 0.2, frame p50 / p95        | 681 / 876 ms  | 27 / 46 ms            |
| Pan at zoom 0.2, p50 / p95       | 866 / 1142 ms | 28 / 38 ms            |
| Pan at zoom 0.57, p50 / p95      | –             | 27 / 33 ms (48 nodes) |
| Same pan, 60-issue graph         | –             | 25–28 / 34–35 ms      |

An idle frame takes 16 ms in this setup, and a graph of 60 issues pans at the
same 25–33 ms, so what is left is the cost of repainting the view in software
under Xvfb, not the number of nodes. A Canvas renderer would not lower that
floor and would lose the per-node click targets, keyboard focus and
accessible names, so the graph stays SVG. The 16 ms limit needs a value from a
real GPU (Mac or Windows) to be called met.

Laying out 10,000 issues with ELK takes 10–12 s in the worker; the view shows
«laying out…» meanwhile and stays responsive.

## What is not a target

bd's own read time is not a Collier target. It depends on the store and the
machine (a full read of 10,000 issues takes 0.7–2.9 s in the cloud, see the
[performance reference](performance-reference.md)), and Collier's answer to it
is to read less through bd, not to gate bd. The reference run reports it; the
gates only cover what Collier adds.

## Where the gates run

- **Every PR**: the frontend gates (`bun run test:coverage` in `check:all`) and
  the CLI-process gate.
- **Weekly and on demand**: `perf reference` for 1,200 and 10,000 issues. The
  report holds a `targets` list; the run fails when a target is missed up to
  10,000 issues. 50,000 can be started by hand (`issues: [50000]`) and takes
  about 17 minutes; there the list from the snapshot takes 96 ms.
- **Before a release**: `endurance` with the app run (both 10,000 issues), which fails on idle CPU at
  or above 0.5 % of one core or on app and WebView memory growing 25 % or more
  from the first to the last quarter of the samples.

The frontend tests check the median against the limit and the p95 against three
times the limit: runners and coverage instrumentation jitter, a real regression
moves the median.

## Changing a target

A target changes only with a decision of the project owner. Record it here with
the date, and change the number in the test that gates it in the same PR.
