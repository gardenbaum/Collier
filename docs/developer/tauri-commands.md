# Tauri Commands (tauri-specta)

Type-safe Tauri command bindings using [tauri-specta](https://github.com/specta-rs/tauri-specta).

## Overview

This app uses tauri-specta to generate TypeScript bindings from Rust commands, providing:

- **Compile-time type checking** - TypeScript catches errors before runtime
- **Auto-generated types** - No manual sync between Rust and TypeScript
- **IDE autocomplete** - Full IntelliSense for command names, parameters, and return types
- **Safe refactoring** - Rename commands safely across the stack

## Usage

### Calling Commands

```typescript
import { commands, type AppPreferences } from '@/lib/tauri-bindings'

// Commands return Result types for error handling
const result = await commands.loadPreferences()

if (result.status === 'ok') {
  console.log(result.data.theme) // Type-safe access
} else {
  console.error(result.error) // Type-safe error
}
```

### Result Type Pattern

Commands that can fail resolve to a `Result<T, E>`. tauri-specta inlines this shape into each command signature (the export runs with `ErrorHandlingMode::Result` in `src-tauri/src/bindings.rs`; tauri-specta's own default would reject the promise instead); import the named type from `@/lib/tauri-bindings` when you need it:

```typescript
import type { Result } from '@/lib/tauri-bindings'
// Result<T, E> = { status: 'ok'; data: T } | { status: 'error'; error: E }
```

See [error-handling.md](./error-handling.md) for comprehensive error handling patterns including structured error types, retry logic, and user feedback.

Handle both cases:

```typescript
const result = await commands.savePreferences({ theme: 'dark' })

if (result.status === 'error') {
  toast.error('Failed to save', { description: result.error })
  return
}

// result.data is available here
toast.success('Saved!')
```

### Propagating errors

There is no `unwrapResult` helper: when errors should propagate to a boundary (TanStack Query functions), throw the error yourself:

```typescript
const result = await commands.loadPreferences()
if (result.status === 'error') throw result.error
return result.data
```

**When to use each pattern:**

| Pattern              | Use When                                                        |
| -------------------- | --------------------------------------------------------------- |
| Throw `result.error` | TanStack Query functions, errors should propagate to a boundary |
| Manual `if/else`     | Event handlers, need explicit error handling (toasts, UI state) |

**TanStack Query example** (preferred pattern for data fetching):

```typescript
import { useQuery } from '@tanstack/react-query'
import { commands } from '@/lib/tauri-bindings'

const { data, error } = useQuery({
  queryKey: ['preferences'],
  queryFn: async () => {
    const result = await commands.loadPreferences()
    if (result.status === 'error') throw result.error
    return result.data
  },
})
// TanStack Query handles the thrown error automatically
```

**Event handler example** (explicit error handling):

```typescript
const handleSave = async () => {
  const result = await commands.savePreferences(preferences)
  if (result.status === 'error') {
    toast.error('Failed to save', { description: result.error })
    return
  }
  toast.success('Preferences saved!')
}
```

## Adding New Commands

### 1. Define the Rust command

```rust
// src-tauri/src/commands/my_feature.rs (app commands) or src-tauri/src/beads/*.rs (bd commands)
use crate::beads::types::BdError;

/// Doc comments end up as JSDoc on the generated TypeScript function.
#[tauri::command]
pub async fn my_new_command(arg: String) -> Result<MyType, BdError> {
    // implementation
}
```

A plain `#[tauri::command]` is all a command needs: tauri-specta (2.0.0-rc.30+) reads argument names, payload keys, the result type, docs and `#[deprecated]` from the metadata Tauri (2.13+) publishes for each command. There is no `#[specta::specta]` attribute anymore. Every argument and result type must implement `specta::Type` (`Serialize` alone is not enough; `collect_commands!` points at the offending command). Prefer `BdError` as the error type; a few window/workspace commands still return `String`.

### 2. Add Type derive to structs

```rust
use specta::Type;

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct MyType {
    pub field: String,
}
```

### 3. Register in bindings.rs

```rust
// src-tauri/src/bindings.rs

pub fn generate_bindings() -> Builder<tauri::Wry> {
    Builder::<tauri::Wry>::new().commands(collect_commands![
        // ... existing commands
        my_feature::my_new_command,  // Add here
    ])
}
```

### 4. Regenerate TypeScript bindings

```bash
bun run rust:bindings
```

This runs `cargo test export_bindings -- --ignored` which generates `src/lib/bindings.ts`.

### 5. Use in frontend

```typescript
import { commands, type MyType } from '@/lib/tauri-bindings'

const result = await commands.myNewCommand('arg')
```

### 6. Commit both files

Always commit:

- Rust changes (the command module and `src-tauri/src/bindings.rs`)
- Generated TypeScript (`src/lib/bindings.ts`)

## File Structure

```
src-tauri/src/
├── commands/           # App commands (preferences, recovery, quick pane, ...)
├── beads/              # bd commands (runner, list, mutations, ...)
├── bindings.rs         # Command registration (collect_commands!) + export test
└── lib.rs              # App setup; debug builds export the bindings on start

src-tauri/Cargo.toml    # specta, tauri-specta, specta-typescript dependencies

src/lib/
├── bindings.ts         # Generated (DO NOT EDIT)
└── tauri-bindings.ts   # Re-exports with project conventions
```

## Known Limitations

### serde_json::Value becomes Value

Commands using `serde_json::Value` (like `saveEmergencyData`) have `Value` typed parameters (re-exported from `@/lib/tauri-bindings`):

```typescript
type Value =
  null | boolean | number | string | Value[] | { [key in string]: Value }
```

Cast when needed:

```typescript
await commands.saveEmergencyData(filename, data as Value)
```

Keep the specta crates on 2.0.0-rc.26 or later: rc.25 registered `serde_json::Value` as an inline type and `bun run rust:bindings` overflowed its stack.

### `Option` fields are optional in TypeScript

In unified serde mode (specta 2.0.0-rc.29+), a struct field of type `Option<T>` is exported as `field?: T | null`, because serde accepts a missing key on deserialize. Rust still always sends `null`, but objects built in the frontend (cache patches, optimistic updates, tests) omit the key, so code reading such a field sees `T | null | undefined`:

```typescript
// ✅ GOOD: covers null and undefined
if (issue.parent == null) { … }
const owner = issue.owner ?? null // where a `T | null` is required

// ❌ BAD: true for an omitted key
if (issue.owner !== null) { … }
```

The ast-grep rule `no-strict-null-on-optional-field` (`.ast-grep/rules/bindings/`) flags `===`/`!==` comparisons of these fields with `null` or `undefined`. It matches by field name (ast-grep has no type information), so when `bun run rust:bindings` adds a new `Option<T>` field, add its name to the rule's `FIELD` regex (the rule file has the command that lists them).

### List rows and details are two types

A list shows an `IssueRow`, a detail an `Issue` (Native-02 A8). A row
has no `description`, `acceptance_criteria`, `notes`, `design`,
`dependencies` or `dependents`: not sent can't be read as empty.
`bd_list`, `bd_ready`, `bd_blocked`, `bd_search`, `bd_query`, the watcher
batches send rows; `bd_show` and the answers of
writes send an `Issue`.

`IssueRow` only derives `Serialize` and has no `serde(default)`, so its
lists and counts are required in TypeScript (`labels: Label[]`,
`dependency_count: number`). An `Issue`, where they may be missing, is
therefore not assignable to a row. The frontend never turns a write's answer into a list row: Rust
sends the row as a watcher batch. Type a new list-side value as `IssueRow`; a
value typed `Issue` accepts a row silently and hides a missing text.

### `u64` / `i64` become `number`

`dangerously_cast_bigints_to_number()` in `bindings.rs` exports 64-bit integers as `number` instead of failing the export. Only use 64-bit integers for values that stay below `Number.MAX_SAFE_INTEGER`.

### Serde aliases leak into the TypeScript types

Bindings are exported in unified serde mode (`disable_serde_phases()` in `bindings.rs`), so a type has one TS shape for both directions. A `#[serde(alias = ...)]` on a `Type` therefore shows up in TypeScript as an accepted alternative (a field becomes "exactly one of `a` / `b`", an enum gains the alias as an extra literal). When aliases only exist to parse `bd` CLI output, put them on a private `Deserialize`-only wire struct and implement `Deserialize` for the exported type through it (see `BdDependency` in `src-tauri/src/beads/types/mod.rs`).

### Bindings generated at runtime

TypeScript bindings are generated when the app runs in debug mode, or via:

```bash
bun run rust:bindings
```

This must be run after changing Rust commands. Release builds never export bindings (`export_ts_bindings` only exists in debug and test builds).

### `tauriEvents` is always generated

tauri-specta always emits a `tauriEvents` object (built-in window events, built with `makeEvent`) into `bindings.ts`, and the builder has no switch to turn it off. The app does not use it; `vite.config.ts` declares `makeEvent` pure (`treeshake.manualPureFunctions`) so the bundler drops the unused calls, and `knip.json` ignores the unused exports of `bindings.ts`.

## Testing

Mock the commands in tests:

```typescript
// src/test/setup.ts
vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    loadPreferences: vi
      .fn()
      .mockResolvedValue({ status: 'ok', data: { theme: 'system' } }),
    savePreferences: vi.fn().mockResolvedValue({ status: 'ok', data: null }),
    // ... other commands
  },
}))
```

## Available Commands

Every command also accepts an optional trailing `options?: InvokeOptions` argument (Tauri invoke headers), omitted below. `Result<T, E>` is the type from `@/lib/tauri-bindings`; `BdError` is the structured error enum from `src-tauri/src/beads/types/error.rs`. The source of truth is `collect_commands!` in `src-tauri/src/bindings.rs` and the generated `src/lib/bindings.ts`.

| Command                       | Parameters                                                                  | Resolves to                            |
| ----------------------------- | --------------------------------------------------------------------------- | -------------------------------------- |
| `getAppMetadata`              | none                                                                        | `Result<AppMetadata, string>`          |
| `writeLogLine`                | `line: LogLine`                                                             | `Result<null, BdError>`                |
| `setDiagnosticLogging`        | `enabled: boolean`                                                          | `Result<null, BdError>`                |
| `isDiagnosticLoggingEnabled`  | none                                                                        | `Result<boolean, BdError>`             |
| `loadPreferences`             | none                                                                        | `Result<AppPreferences, BdError>`      |
| `savePreferences`             | `preferences: AppPreferences`                                               | `Result<null, BdError>`                |
| `sendNativeNotification`      | `title: string, body: string \| null`                                       | `Result<null, BdError>`                |
| `saveEmergencyData`           | `filename: string, data: Value`                                             | `Result<null, BdError>`                |
| `loadEmergencyData`           | `filename: string`                                                          | `Result<Value, BdError>`               |
| `cleanupOldRecoveryFiles`     | none                                                                        | `Result<number, BdError>`              |
| `showQuickPane`               | none                                                                        | `Result<null, string>`                 |
| `dismissQuickPane`            | none                                                                        | `Result<null, string>`                 |
| `toggleQuickPane`             | none                                                                        | `Result<null, string>`                 |
| `getDefaultQuickPaneShortcut` | none                                                                        | `string`                               |
| `updateQuickPaneShortcut`     | `shortcut: string \| null`                                                  | `Result<null, string>`                 |
| `runBdCommand`                | `args: string[], cwd: string`                                               | `Result<BdOutput, BdError>`            |
| `checkBdVersionCmd`           | none                                                                        | `Result<string, BdError>`              |
| `bdExecutablePathCmd`         | none                                                                        | `Result<string, BdError>`              |
| `checkSchemaVersionCmd`       | `cwd: string`                                                               | `Result<number, BdError>`              |
| `readIssuesJsonl`             | `cwd: string`                                                               | `Result<JsonlResult, BdError>`         |
| `detectBd`                    | `cwd: string`                                                               | `Result<BdInfo, BdError>`              |
| `addRecentRepo`               | `path: string`                                                              | `Result<null, string>`                 |
| `getCurrentDir`               | none                                                                        | `Result<string, string>`               |
| `listWorkspaces`              | `current: string \| null`                                                   | `Result<WorkspaceEntry[], string>`     |
| `bdReady`                     | `cwd: string`                                                               | `Result<Issue[], BdError>`             |
| `bdBlocked`                   | `cwd: string`                                                               | `Result<Issue[], BdError>`             |
| `bdSearch`                    | `cwd: string, query: string`                                                | `Result<Issue[], BdError>`             |
| `bdQuery`                     | `cwd: string, query: string`                                                | `Result<Issue[], BdError>`             |
| `bdList`                      | `cwd: string, filters: ListFilters`                                         | `Result<Issue[], BdError>`             |
| `bdGraph`                     | `cwd: string`                                                               | `Result<Graph, BdError>`               |
| `bdCreate`                    | `cwd: string, input: CreateInput`                                           | `Result<Issue, BdError>`               |
| `bdUpdate`                    | `cwd: string, id: string, input: UpdateInput, optimistic: IssueRow \| null` | `Result<Issue, BdError>`               |
| `bdClose`                     | `cwd: string, id: string`                                                   | `Result<Issue, BdError>`               |
| `bdReopen`                    | `cwd: string, id: string`                                                   | `Result<Issue, BdError>`               |
| `bdDelete`                    | `cwd: string, id: string`                                                   | `Result<null, BdError>`                |
| `bdDepList`                   | `cwd: string, id: string`                                                   | `Result<Dependency[], BdError>`        |
| `bdDepAdd`                    | `cwd: string, fromId: string, toId: string, depType: DependencyType`        | `Result<null, BdError>`                |
| `bdDepRemove`                 | `cwd: string, fromId: string, toId: string`                                 | `Result<null, BdError>`                |
| `bdDepTree`                   | `cwd: string, id: string`                                                   | `Result<Dependency[], BdError>`        |
| `bdDepCheckCycle`             | `cwd: string, fromId: string, toId: string`                                 | `Result<boolean, BdError>`             |
| `bdLabelAdd`                  | `cwd: string, issueId: string, label: string`                               | `Result<null, BdError>`                |
| `bdLabelRemove`               | `cwd: string, issueId: string, label: string`                               | `Result<null, BdError>`                |
| `bdLabelPropagate`            | `cwd: string, parentId: string, label: string`                              | `Result<PropagationReport, BdError>`   |
| `bdLabelListAll`              | `cwd: string`                                                               | `Result<LabelWithCount[], BdError>`    |
| `bdAssigneeListAll`           | `cwd: string`                                                               | `Result<AssigneeWithCount[], BdError>` |
| `bdNotify`                    | `title: string, body: string`                                               | `Result<null, BdError>`                |
| `bdShow`                      | `cwd: string, id: string`                                                   | `Result<Issue, BdError>`               |
| `bdHistory`                   | `cwd: string, id: string`                                                   | `Result<HistoryEntry[], BdError>`      |
| `bdComments`                  | `cwd: string, id: string`                                                   | `Result<Comment[], BdError>`           |
| `bdAddComment`                | `cwd: string, id: string, body: string`                                     | `Result<null, BdError>`                |
| `bdStatuses`                  | `cwd: string`                                                               | `Result<StatusCatalog, BdError>`       |
| `bdGateList`                  | `cwd: string, includeClosed: boolean \| null`                               | `Result<GateEntry[], BdError>`         |
| `bdSwarmList`                 | `cwd: string`                                                               | `Result<SwarmSummary[], BdError>`      |
| `bdSwarmStatus`               | `cwd: string, id: string`                                                   | `Result<SwarmStatus, BdError>`         |
| `bdSyncStatus`                | `cwd: string`                                                               | `Result<SyncStatus, BdError>`          |
| `bdSyncCheckRemotes`          | `cwd: string`                                                               | `Result<RemoteCheck[], BdError>`       |
| `attachWatchRepo`             | `repoPath: string`                                                          | `Result<null, string>`                 |
| `bdWorktreeList`              | `cwd: string`                                                               | `Result<WorktreeEntry[], BdError>`     |

## Dependencies

```toml
# src-tauri/Cargo.toml
specta = { version = "=2.0.0-rc.29", features = ["derive", "serde_json1", "chrono04"] }
tauri-specta = { version = "=2.0.0-rc.30", features = ["typescript"] }
specta-typescript = "=0.0.16"
```

Note: Using exact versions (`=`) during the RC phase to prevent breaking changes. The three crates move together (each exporter pins an exact `specta`), and since specta rc.29 feature names carry the dependency version (`serde_json1`, `chrono04`, `uuid1`, ...).

## References

- [tauri-specta GitHub](https://github.com/specta-rs/tauri-specta)
- [Specta documentation](https://specta.dev/docs/tauri-specta/v2)
