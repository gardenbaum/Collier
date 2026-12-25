# Performance reference run

The reference run (Native-01 A01, Collier-67a) gives every
optimisation a fixed before/after comparison. It lives in
`src-tauri/tests/perf_reference.rs` and is `#[ignore]`d, so the normal
suite never pays for it.

## Running it

```sh
cd src-tauri
unset BD_SYNC_REMOTE   # never seed a temp workspace from a real remote
COLLIER_PERF_ISSUES=10000 COLLIER_PERF_RUNS=30 \
  cargo test --release --test perf_reference -- --ignored --nocapture
```

| Variable                  | Default                      | Meaning                                              |
| ------------------------- | ---------------------------- | ---------------------------------------------------- |
| `COLLIER_PERF_ISSUES`     | 1200                         | Fixture size (≥ 1000; 1200, 10000, optionally 50000) |
| `COLLIER_PERF_RUNS`       | 30                           | Warm repetitions per measurement                     |
| `COLLIER_PERF_OUT`        | `target/perf-reference.json` | Report path                                          |
| `COLLIER_PERF_VISIBLE_MS` | unset                        | Visible-update time from a desktop/E2E run           |

In CI, the `perf reference` workflow runs 1200 and 10000 issues every
Monday and on demand, and uploads each JSON report as an artifact.

## What it measures

- **cold**: the first full read (`FULL_LIST_ARGV`) of the new workspace;
- **warm**: median, p95 and max of `COLLIER_PERF_RUNS` further reads;
- **diff**: the watcher's diff (`diff_snapshot`) for 0, 1 and 500
  changed issues, in memory;
- **external**: a real `bd update` (1 issue) and `bd import` (500
  issues) followed by the read and diff that pick it up;
- **visible**: the time until the change is on screen. It needs the
  desktop app; without `COLLIER_PERF_VISIBLE_MS` the report says
  `"desktop_run": "open"`.

The fixture has no randomness: the same issue count yields the same
issues, and the report carries the payload's SHA-256
(`fixture_payload_sha256`) so two runs can prove they used the same
input. Only bd's generated IDs differ.

The app's diagnostics window (Native-01 A05) shows the same costs live
for the active workspace: full reads, hash probes and fallbacks,
read/diff p50/p95, batch size, output bytes, concurrent bd processes
and the event-to-screen time. «Copy report» exports them as JSON.

## Baseline (start of Native-01)

Cloud container, Linux x86_64, 4 cores, bd 1.4.0, embedded storage,
1200 issues, 10 warm runs, commit `e4e9213` (wave start):

| Measurement                            |             p50 |    p95 |
| -------------------------------------- | --------------: | -----: |
| Cold full read                         | 447 ms (single) |      – |
| Warm full read                         |          428 ms | 483 ms |
| Diff, 0 changes                        |          0.8 ms | 0.9 ms |
| Diff, 1 change                         |          0.8 ms | 1.0 ms |
| Diff, 500 changes                      |          1.0 ms | 1.2 ms |
| Read + diff after 1 external change    |          447 ms |      – |
| Read + diff after 500 external changes |          536 ms |      – |

A full list is 413 KB of JSON at this size. The read (one bd process)
dominates; the diff is negligible. Desktop numbers are open.

## List rows without long texts (Native-01 E04)

The list, the watcher batches and Ready/Blocked send list rows
(`IssueRow`, built by `Issue::row`): every field the list, board, facets, filters and epic
progress use, without `description`, `acceptance_criteria`, `notes`,
`design` and the dependency arrays. The detail drawer reads those with
`bd show`; the Rust snapshot keeps the full issues, so activity, graph
and agent insights are computed before the projection. The report
records both sizes under `ipc_bytes`.

| Data                                                | Full issues |    Rows |
| --------------------------------------------------- | ----------: | ------: |
| 1200 issues, ~2 KB Markdown in each text field      |     12.3 MB | 0.49 MB |
| Collier's own tracker (144 issues, `bd list --all`) |      193 KB |  107 KB |

The first line is the unit test `list_rows_cut_ipc_bytes_for_long_markdown`;
the second is bd's JSON with and without the four text fields
(dependency arrays not removed), measured on 16.12.2026.

## Native-02: start and end of the wave

Cloud container, Linux x86_64, 4 cores, bd 1.4.2, embedded storage, 30 warm
runs. Start is commit `f89c406` (v0.6.0), end is the wave's branch before its
release. Both runs shared the machine with builds and tests, so times of a few
milliseconds are only good to about ±30 %.

10,000 issues is the size the wave is built for. 50,000 can be run on demand
(`COLLIER_PERF_ISSUES=50000`, or the workflow's `issues` input); it is a
measuring point, not a target, and seeding it takes several hours (10,000 took
50 minutes here).

### What a read costs (bd itself)

| Measurement                         | 1,200 start | 1,200 end | 10,000 start | 10,000 end |
| ----------------------------------- | ----------: | --------: | -----------: | ---------: |
| Cold full read                      |      425 ms |    460 ms |     3,598 ms |   2,602 ms |
| Warm full read, p50                 |      478 ms |    460 ms |     3,373 ms |   2,924 ms |
| Warm full read, p95                 |      597 ms |    733 ms |     3,653 ms |   3,199 ms |
| Read + diff after 1 external change |      554 ms |    483 ms |     2,503 ms |   2,742 ms |
| Read + diff after 500 changes       |      449 ms |    568 ms |     2,560 ms |   2,945 ms |

The wave did not change how bd is read, and these numbers say so: the
differences are within the noise of the machine. A full read of 10,000 issues
takes about three seconds, and that is bd's time.

The diff was measured again on a quiet machine with the same benchmark built
at both commits: 10,000 unchanged issues 61 ms at the start and 41 ms at the
end (median), one change 49 ms and 45 ms. It did not get slower.

### What a view costs (the `views` section of the report)

Since Native-02 the unfiltered list, the detail and Blocked are answered from
the watcher's snapshot when it is current. The report measures each both ways
on the same fixture:

| View               | 1,200 via bd | 1,200 snapshot | 10,000 via bd | 10,000 snapshot |
| ------------------ | -----------: | -------------: | ------------: | --------------: |
| List (rows as IPC) |       460 ms |         3.3 ms |      2,924 ms |           36 ms |
| Detail             |       382 ms |        0.02 ms |      1,872 ms |         0.02 ms |
| Blocked            |       867 ms |         219 ms |      3,246 ms |          758 ms |

Blocked still asks bd which issues are blocked (`bd blocked --json`, one
process) and takes the rows from the snapshot; before, it also read the full
list. The list payload shrank with `IssueRow` from 5.7 MB to 4.7 MB at 10,000
issues (686 KB to 558 KB at 1,200).

### The core without bd (`bun run rust:bench`)

`src-tauri/benches/core.rs` (Divan) measures parsing, the fold and the
projections on generated issues, without a bd process. Medians on the same
machine, under load:

| Benchmark                    |  1,200 | 10,000 |
| ---------------------------- | -----: | -----: |
| Parse a full list            | 2.6 ms |  48 ms |
| Fold: baseline               | 1.3 ms |  36 ms |
| Fold: nothing changed        | 2.7 ms |  55 ms |
| Fold: one change             | 2.1 ms |  63 ms |
| Fold: 500 changes            | 2.3 ms |  50 ms |
| Unfiltered list rows as JSON | 1.7 ms |  50 ms |
| One detail as JSON           | 1.7 µs | 1.9 µs |
| Baseline batch for a resync  | 1.8 ms |  44 ms |

The `perf reference` workflow runs them as its `core benchmarks` job.

### Signal to screen

Every batch carries when its read was asked for, started, answered and sent
(`BatchTiming`); the frontend adds received, written and on screen
(`src/lib/batch-stages.ts`). The diagnostics window shows the median per stage
and the p95 of the total for the last 200 batches.

#### Reference values (Work-01, 25.12.2026)

Measured in the cloud container: debug build, Xvfb, WebKitGTK, 4 cores, Linux.
An external `bd update --title` changes one visible row; the time runs from
the moment `bd` exits (the write is on disk) until the frame after the new
title is in the row (a `MutationObserver` plus `requestAnimationFrame` in the
page). Twelve writes per size, 1.5 s apart. The stages come from the
diagnostics window after the run (they include the first batches after the
start).

| Size          | Signal to screen p50 |      p95 | `bd update` itself |
| ------------- | -------------------: | -------: | -----------------: |
| 208 issues    |               416 ms |   500 ms |             260 ms |
| 10,000 issues |             1,806 ms | 4,017 ms |             796 ms |

| Stage (p50, diagnostics) | 208 issues | 10,000 issues |
| ------------------------ | ---------: | ------------: |
| queued                   |       1 ms |          1 ms |
| read (`bd list`)         |     230 ms |      1,763 ms |
| diff                     |       1 ms |         55 ms |
| transit (IPC)            |       1 ms |          2 ms |
| apply (rows store)       |       7 ms |         14 ms |
| frame                    |      16 ms |         17 ms |

Collier's own part (queued, diff, transit, apply, frame) is about 26 ms at 208
issues and about 89 ms at 10,000. The rest is the re-read through `bd`, which
grows with the store (585 MB at 10,000 issues here). A faster path from signal
to screen therefore means reading less through `bd`, not a faster frontend.
The raw numbers are in the project files (`work-01/messungen/`). A value on
the desktop app on a fixed machine is still open; read it in the diagnostics
window («Signal to screen») after a few external writes.
