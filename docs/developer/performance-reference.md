# Performance reference run

The reference run (Native-01 A01, Collier-67a) gives every
optimisation a fixed before/after comparison. It lives in
`src-tauri/tests/perf_reference.rs` and is `#[ignore]`d, so the normal
suite never pays for it. The binding targets and the tests that gate
them are in [performance targets](performance-targets.md).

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
| `COLLIER_PERF_FIXTURE`    | unset                        | Keep the seeded workspace here and reuse it          |

In CI, the `perf reference` workflow runs 1200 and 10000 issues every
Monday and on demand, and uploads each JSON report as an artifact.
Seeding 10,000 issues takes about 40 minutes, so the workflow keeps
the seeded workspace in the Actions cache (`COLLIER_PERF_FIXTURE`)
until `scripts/make-large-fixture.sh` or the bd version changes. The
run measures on a copy, so the cached seed never sees its writes; the
report says `"seed_reused": true` when it came from the cache.

## What it measures

- **cold**: the first full read (`FULL_LIST_ARGV`) of the new workspace;
- **warm**: median, p95 and max of `COLLIER_PERF_RUNS` further reads;
- **diff**: the watcher's diff (`diff_snapshot`) for 0, 1 and 500
  changed issues, in memory;
- **external**: a real `bd update` (1 issue) and `bd import` (500
  issues) followed by the read and diff that pick it up;
- **read_paths**: after the one-issue write, each way of asking bd
  (full list, `--brief`, `--updated-after`, `bd query "updated>…"`,
  `bd count`), with the rows and bytes of its answer;
- **targets**: the view-switch target (< 50 ms) for the list and the
  detail from the snapshot; a miss fails the run up to 10,000 issues
  (Tempo-02 package 0);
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

## Tempo-01: ways of reading after one change (26.12.2026)

Cloud container, Linux x86_64, 4 cores, bd 1.4.2, embedded storage,
10,000 issues from the cached seed, 10 runs each (`read_paths`). The
one change is a `bd update --title`; every incremental read found
exactly that issue.

| Way of reading                |   Rows |  Answer |      p50 |      p95 |
| ----------------------------- | -----: | ------: | -------: | -------: |
| Full list (`FULL_LIST_ARGV`)  | 10,000 | 3.50 MB | 1,727 ms | 1,788 ms |
| Full list, `--brief`          | 10,000 | 3.50 MB | 1,757 ms | 1,837 ms |
| `bd list --updated-after <t>` |      1 |   477 B | 1,356 ms | 1,432 ms |
| `bd query "updated><t>"`      |      1 |   477 B |   496 ms |   543 ms |
| `bd count`                    |      – |    43 B |   372 ms |   411 ms |

`bd query` answers the same question as `--updated-after` in a third
of the time, because `bd list` still loads every issue before it
filters. `--brief` saves nothing on this fixture: its issues carry
no long texts. A bd process that does almost nothing (`bd count`)
already costs 372 ms at this size; that is the floor of any CLI read.

What `updated_at` does not see (checked by hand, bd 1.4.2): adding a
comment, a label or a dependency leaves `updated_at` unchanged, and a
deleted issue disappears without trace (only `bd count` drops). An
incremental read alone therefore misses changes. Embedded storage has
no `bd sql`, so Collier cannot ask which table moved. The quick read
can only show a change early; a full read must still confirm it. In
server mode `DOLT_HASHOF_TABLE` tells which tables changed, so there
the full read can be skipped when only `issues` moved.

## Tempo-01: the quick read (package 2)

From 2,000 issues on (`QUICK_READ_MIN_ISSUES`), a change signal first
runs `bd query "updated>…"` for the issues updated since a minute
before the last full read started, lays them over the snapshot and
sends the delta at once (`refresher.rs`, `fold_quick`). The full read
runs right after it and confirms; it alone brings new comments, labels,
dependencies and deleted issues, which leave `updated_at` alone. The
snapshot's generation only moves with the full read, so views that
wait for a current snapshot still wait for it.

The two reads run one after the other on purpose: bd processes on one
embedded store wait for each other. At 10,000 issues a query started
beside a full list took 4.4 s instead of 0.5 s.

Measured against real bd (`quick_read_against_real_bd`, 10,000 issues,
cloud, release build, 5 external `bd update --title`), from the
moment `bd update` exited:

| Moment                         | Before Tempo-01 |     With the quick read |
| ------------------------------ | --------------: | ----------------------: |
| The new title is in a batch    |      ≈ 1,800 ms | 519–609 ms (p50 599 ms) |
| The full read has confirmed it |      ≈ 1,800 ms |          2,352–2,729 ms |

A change the quick read cannot see (comment, label, dependency,
deletion) now waits for the quick read plus the full read, about 0.5 s
longer than before. Below 2,000 issues nothing changes. The
diagnostics window counts quick reads separately.

## Tempo-01: `bd serve` for Dolt-server workspaces (package 3)

In server mode the watcher starts `bd serve --addr 127.0.0.1:0` once
per workspace and reads the full list
(`/v0/beads/issues?all=true&sort=priority`, paged by `next_cursor`) and
the count (`/v0/beads/issues:count`) over HTTP. `sort=priority` gives
the CLI's order row for row, and the fields are the same: the ignored
test `serve_against_real_bd` compares both reads in full. Everything
else stays on the CLI.

Measured with `serve_against_real_bd` (10,000 issues, local Dolt
server 2.9.1, cloud, release build, 5 runs each):

| Read             | CLI (server mode) |     `bd serve` |
| ---------------- | ----------------: | -------------: |
| Full list, p50   |            718 ms | 522 ms (−27 %) |
| Full list, range |        690–756 ms |     506–545 ms |
| Count            |     ≈ 110 ms (1k) |           4 ms |

The same 10,000 issues in an embedded store take about 1,730 ms per
full read (package 0), so a Dolt server alone already more than halves
the read; `bd serve` takes another fifth off it. At 1,000 issues the
full list took 70 ms over HTTP against 170 ms through the CLI.

## Tempo-01: the start cache (package 4)

The rows of the last confirmed read come from a file on the next start
(`beads/start_cache.rs`). Measured with `start_cache_against_real_bd`
(10,000 issues, embedded, release build): the file is 4.5 MB, written in
38 ms and read in 21 ms, against 2,088 ms for the `bd list` it replaces.

In the app (debug build, Xvfb, cloud, `/tmp/ws10k`), from the page start
until the first issue row is on screen:

| Start                         |      First row | Rows confirmed by bd |
| ----------------------------- | -------------: | -------------------: |
| Without a cache (first start) |      11,124 ms |            11,124 ms |
| With the cache (3 restarts)   | 1,188–1,287 ms |      8,482–11,694 ms |

The confirmation still takes as long as before: at start several bd
reads (watcher seed, `bd_list`, compatibility check, summary) queue on
the embedded store. Until it arrives, the notice under the page header
says which saved state is shown, and writes wait for it.

## Tempo-01: issue tabs and split view (package 7)

Measured live in the app (debug build, Xvfb, cloud, `/tmp/ws10k`, 10,000
issues), after the first full read:

| Step                                   |   p50 |   p95 / max |
| -------------------------------------- | ----: | ----------: |
| Switch to another tab (Ctrl+Tab)       | 72 ms | 96 ms (p95) |
| Switch the active half of a split view | 37 ms | 47 ms (max) |

Both stay under the 100 ms target of the package. A half switch swaps the
view, filter and layout of the two halves in the stores; neither half reads
through `bd` again.

## Tempo-01: frontend share and start bundle (package 9)

The Svelte check of Tempo-01 (whether another frontend framework would make
Collier faster) rests on two numbers, kept here so a later check can compare.

**Frontend share of signal to screen.** Of the 1,806 ms p50 at 10,000 issues
(Work-01, above), the frontend stages are transit 2 ms, apply 14 ms and frame
17 ms: about 33 ms, under 2 %. The rest is the read through `bd` (1,763 ms)
and the diff in Rust (55 ms). A faster framework could win at most those
33 ms.

**Start bundle** (gzipped, `bun run build:analyze`, 1.1.2027, with the
agent cockpit of wave 2027; de/fr catalogs load on demand):

| Part                          |   Size | Budget |
| ----------------------------- | -----: | -----: |
| Initial payload               | 393 KB | 425 KB |
| Total                         | 542 KB | 580 KB |
| Largest lazy chunk (Markdown) |  47 KB | 300 KB |

At v0.2.0 the initial payload was 340 KB. It grew by 64 KB over eight
waves; new tool views load lazily (`React.lazy` in `ViewsRouter`), so most
growth lands in the total, not in what the window loads at start.

## Tempo-02: reference and endurance runs (package 9)

GitHub runners (Linux x86_64), bd 1.4.2, embedded storage, 29.12.2026, commit
`3b8bd1e` (packages 0–6). Medians (p50):

| Answer                    |    1,200 |   10,000 |
| ------------------------- | -------: | -------: |
| Cold full read through bd |   466 ms | 6,126 ms |
| Warm full read through bd |   407 ms | 1,605 ms |
| List from the snapshot    |     2 ms |    18 ms |
| Detail through bd         |   341 ms | 1,101 ms |
| Detail from the snapshot  | < 0.1 ms | < 0.1 ms |

The cold read is a single sample. 50,000 issues gave no value: the job was
cancelled at its limit of 350 minutes before the reference run reported
anything. Seeding 10,000 issues took 28 minutes of that run's sibling job.

**Endurance, 60 minutes, 10,000 issues**, 98 cycles that change 500 issues
each:

| Measurement                                    |  Start |      End |
| ---------------------------------------------- | -----: | -------: |
| Memory of the Rust core (first / last quarter) | 135 MB |   137 MB |
| bd processes left over                         |      0 |        0 |
| bd's store on disk                             | 988 MB | 1,777 MB |
| Idle read and diff, p50 of 20 cycles           |  1.9 s |    2.5 s |

Collier's memory is flat, but the reads through bd got about a third slower
while its store nearly doubled. The follow-up below shows that the store is the
cause.

**App run, 30 minutes, 25 issues**: app and WebView memory grew 1.7 %, idle CPU
was 0.18 % of one core over 120 s.

## After Tempo-02: 50,000 issues, the grown store, the app at 10,000 (30.12.2026)

GitHub runners (Linux x86_64), bd 1.4.2, embedded storage, commit `168afc6`.
Runs: [perf reference](https://github.com/gardenbaum/Collier/actions/runs/52708339707),
[endurance](https://github.com/gardenbaum/Collier/actions/runs/52708342899).

The large fixture now carries its edges in one `bd import` instead of wiring
them afterwards with `bd dep add --file` (Collier-3jg.23). That also leaves a
smaller store (463 instead of 912 MB at 10,000 issues), so the reads below are
faster than on 29.12.2026 without a change in Collier. Compare new runs with
this table, not with the older ones.

| Medians (p50)                     |   10,000 |    50,000 |
| --------------------------------- | -------: | --------: |
| Seeding                           |     42 s |     187 s |
| bd's store after seeding          |   463 MB |  2,934 MB |
| Cold full read through bd (n = 1) | 3,366 ms | 14,231 ms |
| Warm full read through bd         | 1,069 ms |  4,197 ms |
| Changed issues only (`bd query`)  |   286 ms |    906 ms |
| Detail through bd                 |   568 ms |  1,913 ms |
| List from the snapshot            |    19 ms |     96 ms |
| Detail from the snapshot          | < 0.1 ms |  < 0.1 ms |
| Diff after one change             |    23 ms |    127 ms |

**Endurance, 60 minutes, 10,000 issues**, 105 cycles that change 500 issues
each. At the end the run cleans the store up (`bd gc --skip-decay`) and reads
the same issues again (Collier-3jg.24):

| Measurement                       | Start  | End      | After the clean-up |
| --------------------------------- | ------ | -------- | ------------------ |
| bd's store on disk                | 471 MB | 1,186 MB | 59 MB              |
| Full read, p50 of 20              | 1.22 s | 1.88 s   | 0.65 s             |
| Memory of the Rust core           | 134 MB | 134 MB   | –                  |
| bd processes left over, any cycle | 0      | 0        | –                  |

The start value includes the diff (about 20 ms). The rows are the same before
and after the clean-up, so the grown store is what slows the reads down. bd does
not clean up on its own in embedded mode. Collier suggests it from 300 MB on
(`StoreSizeNotice`) and leaves the decision to the user, because `bd gc` also
squashes Dolt history older than 30 days.

**App run, 30 minutes, 10,000 issues** (debug build, Xvfb, 937 view changes,
61 samples; Collier-3jg.25):

| Memory           | First sample |  Highest |     Last | Growth\* |
| ---------------- | -----------: | -------: | -------: | -------: |
| collier          |       279 MB |   519 MB |   503 MB |   +6.4 % |
| WebKit processes |       523 MB |   611 MB |   548 MB |   −0.8 % |
| Total            |       801 MB | 1,084 MB | 1,051 MB |   +2.7 % |

\* Median of the first quarter of the samples against the last quarter. The first
sample is taken right after the start; the total reaches about 1,020 MB within
two minutes and stays between 1,005 and 1,084 MB from then on.

Idle CPU was 0.31 % of one core over 120 s (target < 0.5 %).
