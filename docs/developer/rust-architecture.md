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
└── utils/           # Utility modules
    ├── mod.rs
    └── platform.rs  # Platform-specific helpers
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

Platform utilities live in `utils/platform.rs`.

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

## The Core Runs Without Tauri

`src-tauri/src/beads/` is the application's core: reading bd, the watcher's snapshot, diffs, graph, reports. It must run and be tested without a Tauri app (Native-02 D2):

- A Tauri type (`tauri::State`, `AppHandle`, `Window`) appears in `beads/` only in the signature of a `#[tauri::command]` function. That function is a thin shell: it takes what it needs out of the state and calls a plain function.
- The work is in plain functions that take values (`&Path`, a `&Snapshot`, a `Vec<Issue>`): `show_via_bd`, `blocked_among`, `Snapshot::detail`, `graph::build`. Tests and benchmarks call those.
- The watcher is the one place that pushes to the frontend. It does so through the `EventSink` trait (`watcher/refresher.rs`); `AppHandle` implements it, tests use a recorder.

`tests/architecture.rs` enforces the first point: it fails when a Tauri state or handle shows up in `beads/` outside a command signature or the `EventSink` implementation.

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

## Expanding This Architecture

When adding new features:

1. **New command domain?** Create new file in `commands/`
2. **New shared types?** Add to `types.rs`
3. **Platform-specific utils?** Add to `utils/platform.rs`
4. **New plugin?** Register in `lib.rs` setup
