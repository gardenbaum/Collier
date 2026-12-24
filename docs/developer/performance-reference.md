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
