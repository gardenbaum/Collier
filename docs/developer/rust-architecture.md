# Rust Architecture

Module organization and patterns for the Tauri backend.

## Module Structure

```
src-tauri/src/
├── main.rs          # Entry point (just calls lib::run())
├── lib.rs           # App setup, plugins, startup logic
├── bindings.rs      # tauri-specta command registration
├── types.rs         # Shared types, constants, validation
├── commands/        # Command handlers by domain
│   ├── mod.rs       # Re-exports all command modules
│   ├── preferences.rs
│   ├── notifications.rs
│   ├── quick_pane.rs
│   └── recovery.rs
└── beads/           # bd CLI bridge, watcher, sync
```

## Adding New Commands

### 1. Create or update a command module

```rust
// src-tauri/src/commands/my_feature.rs
use tauri::AppHandle;

/// Brief description of what this command does.
#[tauri::command]
pub fn my_command(app: AppHandle, input: String) -> Result<String, String> {
    // Implementation
    Ok(format!("Processed: {input}"))
}
```

### 2. Export from commands/mod.rs

```rust
pub mod my_feature;
```

### 3. Register in bindings.rs

```rust
pub fn generate_bindings() -> Builder<tauri::Wry> {
    use crate::commands::{my_feature, /* ... */};

    Builder::<tauri::Wry>::new().commands(collect_commands![
        my_feature::my_command,
        // ... other commands
    ])
}
```

### 4. Regenerate TypeScript bindings

```bash
bun run rust:bindings
```

## Type Patterns

### Shared Types (types.rs)

Types shared between commands go in `types.rs`:

```rust
use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct MyData {
    pub field: String,
}
```

**Note:** `#[derive(Type)]` from specta is required for TypeScript generation.

### Error Types

Use typed enums for errors the frontend needs to handle:

```rust
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(tag = "type")]
pub enum MyError {
    NotFound,
    ValidationError { message: String },
    IoError { message: String },
}
```

The `#[serde(tag = "type")]` makes errors easy to match in TypeScript:

```typescript
if (error.type === 'ValidationError') {
  console.log(error.message)
}
```

### Validation Functions

Keep validation in `types.rs` for reuse:

```rust
pub fn validate_input(input: &str) -> Result<(), String> {
    if input.is_empty() {
        return Err("Input cannot be empty".to_string());
    }
    Ok(())
}
```

## Platform-Specific Code

Use conditional compilation for platform-specific behavior:

```rust
#[cfg(target_os = "macos")]
fn macos_specific() { /* ... */ }

#[cfg(desktop)]
fn desktop_only() { /* ... */ }

#[cfg(not(target_os = "linux"))]
fn non_linux() { /* ... */ }
```

## Plugin Registration (lib.rs)

Plugins are registered in `lib.rs` during app setup:

```rust
// Desktop-only plugins
#[cfg(desktop)]
{
    app_builder = app_builder.plugin(tauri_plugin_window_state::Builder::new().build());
}

// All platforms
app_builder = app_builder
    .plugin(tauri_plugin_fs::init())
    .plugin(tauri_plugin_dialog::init())
```

**Order matters:** Single-instance plugin must be registered first.

## Conventions

| Pattern           | Example                                                       |
| ----------------- | ------------------------------------------------------------- |
| Command naming    | `snake_case` (`load_preferences`, not `loadPreferences`)      |
| Error returns     | `Result<T, String>` for simple errors, typed enum for complex |
| Logging           | Use `log::info!`, `log::debug!`, etc.                         |
| String formatting | `format!("{variable}")` not `format!("{}", variable)`         |
| App handle        | Pass `AppHandle` not `Window` when possible                   |

Keep the production part of a file (before `#[cfg(test)]`) at about 600 lines or less (Tempo-01 package 6). A module that grows past that becomes a directory: `mod.rs` keeps the core and re-exports the rest (`pub use deps::*;`), so command paths such as `mutations::bd_dep_add` stay the same. Examples: `beads/mutations/` (issues, `deps`, `labels`, `bulk`), `beads/runner/` (`locate` for finding bd, `commands` for the Tauri wrappers), `beads/types/` (`error`, `graph`, `labels`), `beads/watch_batch/` (`activity`) and `beads/watcher/quick.rs`. Tests move with the code they test; shared test helpers stay in the parent's `tests` module as `pub(super)`.

## The Core Runs Without Tauri

`src-tauri/src/beads/` is the application's core: reading bd, the watcher's snapshot, diffs, graph, reports. It must run and be tested without a Tauri app (Native-02 D2):

- A Tauri type (`tauri::State`, `AppHandle`, `Window`) appears in `beads/` only in the signature of a `#[tauri::command]` function. That function is a thin shell: it takes what it needs out of the state and calls a plain function.
- The work is in plain functions that take values (`&Path`, a `&Snapshot`, a `Vec<Issue>`): `show_via_bd`, `blocked_among`, `Snapshot::detail`, `graph::build`. Tests and benchmarks call those.
- The watcher is the one place that pushes to the frontend. It does so through the `EventSink` trait (`watcher/refresher.rs`); `AppHandle` implements it, tests use a recorder.

`tests/architecture.rs` enforces the first point: it fails when a Tauri state or handle shows up in `beads/` outside a command signature or the `EventSink` implementation.

## Reading Issues: the Beads Adapter

Every read that answers with issues goes through `beads/adapter.rs` (Tempo-01 package 1): the watcher's full read, the filtered lists, ready, blocked, search, query, the graph, the insights and the detail (`bd show`). Callers ask `adapter::source_for(path)` for an `IssueSource` and call one of its methods:

| Method          | bd today                                     | Used by                                 |
| --------------- | -------------------------------------------- | --------------------------------------- |
| `all`           | `bd list --all --limit 0 --json`             | watcher, graph, insights, summary       |
| `issues(argv)`  | the given read (`list …`, `ready`, `search`) | list, ready, blocked, search, assignees |
| `updated_since` | `bd query "updated>…" --all --limit 0`       | (package 2)                             |
| `count`         | `bd count --json`                            | (package 2)                             |
| `show`          | `bd show <id> --json`                        | detail                                  |

Two sources exist. `Cli` runs one bd process per read through `runner`. `ServedSource` (`beads/serve.rs`, Tempo-01 package 3) answers `all` and `count` over HTTP from a `bd serve` child on `127.0.0.1` for Dolt-server workspaces and hands every other method to `Cli`. The watcher starts that child for a server-mode workspace and drops it with the watcher; `source_for` picks `ServedSource` while it runs. Any HTTP error falls back to the CLI for that read and ends serving the workspace, so a broken server costs one failed request, not a broken view. Embedded workspaces refuse `bd serve` and always read through the CLI. `updated_since` misses new comments, labels and dependencies and deleted issues (bd does not move `updated_at` for them), so it never replaces a full read.

`tests/architecture.rs` fails when issues are parsed or the full-list argv is used outside `adapter.rs` and `envelope.rs`. Writes and the single-purpose bd features (sync, GitHub, compact, templates, …) still call `runner` directly: they are not issue reads, and the write lock lives there.

There is no separate `BdIssue` type. bd 1.4 prints the same shape the core uses (`Issue`, priority as a number), the parse happens only in the adapter, and `tests/cli_contract.rs` checks the shape against real bd. Should bd's shape and the core's drift apart, the mapping goes into the adapter. The IPC side has its own types already: `IssueRow` for lists, `Issue` for the detail.

## One Crate, Not a Cargo Workspace

Decision of Native-02 (D1, 24.12.2026): the Rust side stays one crate. A split into `collier-domain`, `-beads`, `-engine`, `-sync`, `-analysis` and `-desktop` was proposed and is not done.

- What a split would enforce is enforced already: `tests/architecture.rs` keeps Tauri out of the core, and the core's functions run in tests and benchmarks without an app.
- The core is about 22,000 lines in 46 files. Crate borders would mostly cut through `watcher`, `watch_batch` and `read_share`, which change together.
- The cost is real: every type that crosses IPC needs `specta::Type` in the lowest crate, the release profile and CI caches are per workspace, and the bindings test has to collect types from several crates.

Look at it again when a second program needs the core (a command line tool, a headless service) or when building the benchmarks without the Tauri system libraries becomes worth it. The first step would then be one `collier-core` crate for `beads/`, not six.

## One View: Confirmed Rows and Writes in Flight

The frontend shows one view of a workspace and Rust owns it (Native-02 C3). The watcher's snapshot holds the confirmed rows of the last read. `watcher/pending.rs` (`PendingWrites`) holds the rows of writes that are not confirmed yet and lays them over every batch before it is sent:

| Moment                                                            | What Rust does                                                                                                   |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| A write starts with a row to show (`bd_update` with `optimistic`) | Sends that row at once as a delta; the id is listed in the batch's `pending`.                                    |
| A read finishes while the write runs                              | Its batch carries the shown row for that issue, not the one it read.                                             |
| bd accepts the write                                              | Sends bd's answer as the row.                                                                                    |
| bd refuses the write                                              | Sends the confirmed row again, at once.                                                                          |
| No answer (timeout, unreadable answer)                            | Keeps the row shown and asks for a read.                                                                         |
| A read that started after the write ended is folded               | Drops the row; if the confirmed row differs from the one shown and the diff does not carry it, it is sent along. |

Such a batch is an ordinary delta with the next revision (`watch_batch::view_batch`), so the frontend applies it like any other and needs no rule of its own for edits. A command takes part through `WatcherState::write`, which returns a `WriteTicket`; `ticket.finish(&result)` reports bd's answer, and a ticket dropped without it counts as an unclear write. `bd_close`, `bd_reopen` and `bd_unclaim` use a ticket without a row, so their answer is on screen before the next read.

"Started after the write ended" is decided by the workspace generation (`read_share`): every write bumps it, a read remembers the generation it started at.

## Writes to a Workspace

Every `bd` call that may write takes the per-workspace `WriteLock` (`beads/lock.rs`), keyed by the canonical repo path: edits through `runner::run_bd_locked` (2 s wait), sync and setup in `beads/sync.rs` for the whole exchange (30 s wait), raw commands unless `is_read_only_command` knows them as reads. A new write command takes `write_lock: tauri::State<'_, WriteLock>` and goes through `run_bd_locked`. Agents outside the app don't see this lock; bd's own locking and the watcher cover them.

## Start Cache: Rows Before the First Read

`beads/start_cache.rs` (Tempo-01 package 4) keeps the rows of each workspace's last confirmed full read in `<app cache>/start-cache/<FNV-1a of the path>.json`: written after a confirmed watcher read (at most every 30 s per workspace), after an unfiltered `bd_list` that went to bd, and once more when a watcher stops. Only the newest 12 files stay.

On the first load of a workspace in a run, `useBeadList` asks `bd_cached_rows` first and seeds the rows store with them, marked `cachedAt`. The real read follows as before; its seed or the watcher's first batch clears the mark, and `CachedRowsNotice` under the page header goes with it. A workspace that had a confirmed read in this run is never offered the cache again.

Cached rows are not what bd says now, so handing them out holds the workspace's writes: `run_bd_locked` first waits in `start_cache::until_confirmed` until the confirming read or 8 s. The held write is not lost, it starts late. The in-memory limit for inactive workspaces is in the frontend (`src/lib/workspace-cache.ts`, 6 workspaces); Rust holds the snapshot of the attached workspace only.

## Rules and Their Settings

The thresholds of the issue rules are settings that Rust holds (`beads/rules.rs`, Tempo-01 package 5): when an in-progress claim without a lease counts as orphaned (`orphan_hours`), when a blocked issue needs attention (`stale_blocked_days`) and when a due date is "due soon" (`due_soon_hours`). They are saved with the preferences (`AppPreferences::rules`), put in force at startup and on every save, and edited in Preferences → General.

- `bd_agent_insights` takes no thresholds from the UI; it reads `rules::current()`.
- The UI keeps a reactive copy: `useRules()` reads the preferences query, and every save sends `preferences-changed` with the saved preferences, which `installPreferencesSync` writes into each window's query cache.
- The due-state rule is `rules::due_state`. The badges and the «Due soon» filter evaluate it in the UI every minute (`dueState` in `src/lib/schedule.ts`) with the threshold from `useRules()`; `src/test/fixtures/schedule-parity.json` holds both implementations to the same answers.

Where the rest of the domain logic lives (checked for Tempo-01): dependency analysis and the critical path (`graph.rs`, `insights.rs`), agents and attention (`insights.rs`), pending writes and conflicts (`watcher/pending.rs`), revisions (`watch_batch.rs`) and the start cache are Rust. What stays in the UI only arranges rows Rust sent: local filtering and sorting of the list (`issue-filter.ts`, `issue-sort.ts`, held to bd by `filter-parity.json`), the board's columns, the graph view's hide/focus filter and the epic progress bar (closed children over all children of the rows on screen).

## Tests, Cancellation and the Test Runner

Checked for Tempo-01 package 8:

- **Property tests.** `beads/watch_batch/proptests.rs` uses `proptest` (dev-dependency only) on the fold and the activity diff. For any two reads, the batch applied to the old rows the way the frontend does gives the new rows. A delta names each id once, the facets kept incrementally equal a full count, and a reorder still lands. The frontend keeps its own fast-check tests for how it applies batches.
- **Cancellation.** No `CancellationToken`: the existing path covers every case. Each bd child runs with `kill_on_drop(true)`, so dropping a call kills the process (`runner` test `cancelling_the_call_kills_the_child`). A shared read is aborted when its last waiter leaves (`read_share`). A watcher stops through `Refresher::stop`, an `AtomicBool` plus `Notify`; the server poll and retries wait on `until_stopped()` in a `select!`. A `Notified` future gets `notify_waiters` wake-ups from the moment it is created, so the check-then-wait has no gap. Use the same `until_stopped()` for any new long-running task of a watcher.
- **cargo nextest.** Measured 26.12.2026 on 4 cores: `cargo test` took 178 s, `cargo nextest run` 153 s (497 tests, all green). Almost all the time goes into the bd integration tests (`detail_parity`, `cli_contract`, `fixture`, 30–45 s each), which nextest cannot shorten. CI stays on `cargo test`, so it needs no extra tool. Locally `cargo nextest run` works as is.

## Expanding This Architecture

When adding new features:

1. **New command domain?** Create new file in `commands/`
2. **New shared types?** Add to `types.rs`
3. **New plugin?** Register in `lib.rs` setup
