# Testing

Testing patterns for Rust and TypeScript, with focus on Tauri-specific mocking.

## Running Tests

```bash
bun run check:all      # All tests and checks
bun run test           # TypeScript tests (watch mode)
bun run test:run       # TypeScript tests (single run)
bun run test:coverage  # TypeScript tests + coverage floors (used by check:all)
bun run rust:test      # Rust tests
```

`check:all` runs the Vitest suite with coverage and fails when it drops
below the floors in `vitest.config.ts` (statements/lines/functions 97 %,
branches 95 %). New code needs tests that keep it above those floors.

## TypeScript Testing

Uses **Vitest** + **@testing-library/react**. Configuration in `vitest.config.ts`.

### Test File Location

Place tests next to the code they test:

```
src/components/ui/Button.tsx
src/components/ui/Button.test.tsx
```

### Mocking Tauri APIs (Critical)

Tauri commands must be mocked since tests run outside the Tauri environment. Mocks are configured in `src/test/setup.ts`:

```typescript
// src/test/setup.ts
import { vi } from 'vitest'

// Mock Tauri event APIs
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}))

vi.mock('@tauri-apps/plugin-updater', () => ({
  check: vi.fn().mockResolvedValue(null),
}))

// Mock typed Tauri bindings (tauri-specta generated)
vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    greet: vi.fn().mockResolvedValue('Hello, test!'),
    loadPreferences: vi
      .fn()
      .mockResolvedValue({ status: 'ok', data: { theme: 'system' } }),
    savePreferences: vi.fn().mockResolvedValue({ status: 'ok', data: null }),
    sendNativeNotification: vi
      .fn()
      .mockResolvedValue({ status: 'ok', data: null }),
    saveEmergencyData: vi.fn().mockResolvedValue({ status: 'ok', data: null }),
    loadEmergencyData: vi.fn().mockResolvedValue({ status: 'ok', data: null }),
    cleanupOldRecoveryFiles: vi
      .fn()
      .mockResolvedValue({ status: 'ok', data: 0 }),
  },
}))
```

### Testing with Mocked Commands

```typescript
import { vi } from 'vitest'
import { commands } from '@/lib/tauri-bindings'

const mockCommands = vi.mocked(commands)

test('loads preferences', async () => {
  mockCommands.loadPreferences.mockResolvedValue({
    status: 'ok',
    data: { theme: 'dark' },
  })

  // Test code that calls loadPreferences
})
```

### Test Wrapper for Providers

Components using TanStack Query need a provider wrapper:

```typescript
// src/test/utils.ts
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ReactNode } from 'react'

export function createTestQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  })
}

export function TestProviders({ children }: { children: ReactNode }) {
  const queryClient = createTestQueryClient()
  return (
    <QueryClientProvider client={queryClient}>
      {children}
    </QueryClientProvider>
  )
}
```

Usage:

```typescript
import { render } from '@testing-library/react'
import { TestProviders } from '@/test/utils'

test('component with query', () => {
  render(
    <TestProviders>
      <MyComponent />
    </TestProviders>
  )
})
```

### Testing Zustand Stores

```typescript
import { renderHook, act } from '@testing-library/react'
import { useUIStore } from '@/store/ui-store'

test('toggles sidebar visibility', () => {
  const { result } = renderHook(() => useUIStore())

  expect(result.current.leftSidebarVisible).toBe(true)

  act(() => {
    result.current.setLeftSidebarVisible(false)
  })

  expect(result.current.leftSidebarVisible).toBe(false)
})
```

### Property Tests (fast-check)

Invariants of the local issue list run as property tests with
[fast-check](https://fast-check.dev): `src/lib/issue-list.property.test.ts`
checks that filtering keeps exactly the matching issues in order, that
narrowing a selection never adds issues, and that sorting is a
permutation that does not depend on input order (ties sort by id).
The generators live in `src/test/issue-arbitraries.ts`.

`src/lib/issue-filter.bd-parity.test.ts` compares the local filter
with real bd: for random selections it checks that filtering the
`bd list --all` dataset returns what `bd list` with those filters
returns. It only runs with `BD_PARITY_WORKSPACE=<bd workspace>`:

```bash
scripts/make-fixture.sh /tmp/parity-ws
BD_PARITY_WORKSPACE=/tmp/parity-ws bunx vitest run src/lib/issue-filter.bd-parity.test.ts
```

The nightly `bd matrix` workflow (`.github/workflows/bd-matrix.yml`)
runs it, plus the Rust integration tests in `src-tauri/tests/`
(`fixture`, `graph`, `blocked`, `cli_contract`), for the oldest
supported bd (1.3.4), the last 1.4 release (1.4.2), the version PR CI
and E2E pin (`BEADS_VERSION`, currently 1.5.1) and the latest release. The job summary names the bd
version and the parity seed; rerun a failure locally with
`BD_PARITY_SEED=<seed>`. The workflow sets `COLLIER_REQUIRE_BD=1`, so
a test that would skip for a missing bd or workspace fails instead.

Its job `schema gate` runs `src-tauri/tests/schema_gate.rs` with two
binaries (`COLLIER_BD_OLD` = 1.4.2, `COLLIER_BD_NEW` = 1.5.1): bd 1.5
must refuse a 1.4 database with `migrate_consent` until
`bd migrate schema` runs, and 1.4 must then refuse it with
`schema_skew`. Both answers parse into the `SchemaGate` that
`SchemaGateDialog` shows (`beads::migrate`).

`cli_contract.rs` covers the CLI shapes the app parses: list rows, an
empty list, the blocked set and the table-hash probe. Embedded storage
has no `bd sql`; there the probe must fail as unsupported, not as a
transient error. Server-mode hashes are covered by the E2E sync job.

### Generated bindings

`src/lib/bindings.ts` is generated from the Rust types. The Rust test
`bindings::tests::committed_bindings_match_the_rust_types` regenerates
it into a temp file and fails with the first differing lines when the
committed file is out of date, so a changed wire struct without
`bun run rust:bindings` fails `check:rust` locally and in CI.

### IPC contract samples

The bindings say what specta believes a type looks like; serde decides
what goes over the wire. `src-tauri/src/bindings/contract.rs` serialises
populated values of the IPC types (`Issue` as detail and as row,
`WatcherBatch` as baseline, delta and store, `UpdateInput`,
`ListFilters`) and writes them to
`src/lib/ipc-contract.generated.test.ts` as `{...} satisfies T`.
`bun run typecheck` fails when serde sends another shape than the
bindings declare, or a field they don't know. `bun run rust:bindings`
regenerates the file, and
`bindings::contract::tests::committed_contract_samples_match_the_rust_types`
fails when the committed one is out of date. Add a sample there for
every new type with a hand-written `Serialize`, `Deserialize` or `Type`.

## Rust Testing

### Unit Tests

```rust
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_preferences_default() {
        let prefs = AppPreferences::default();
        assert_eq!(prefs.theme, "system");
    }
}
```

### Async Tests

```rust
#[tokio::test]
async fn test_async_operation() {
    let result = some_async_fn().await;
    assert!(result.is_ok());
}
```

### File Operation Tests

Use `tempfile` for tests that need file system access:

```rust
use tempfile::TempDir;

#[test]
fn test_file_operations() {
    let temp_dir = TempDir::new().unwrap();
    let file_path = temp_dir.path().join("test.json");

    // Test write
    std::fs::write(&file_path, "{}").unwrap();

    // Test read
    let content = std::fs::read_to_string(&file_path).unwrap();
    assert_eq!(content, "{}");
}
```

### Tests Against External Tools (Ignored by Default)

Tests that need tools beyond `bd` (which the fixture tests skip without)
are `#[ignore]`d so `check:all` stays fast and hermetic, and still return
early with `SKIP:` when the tool is missing. Run them explicitly:

```bash
cd src-tauri
cargo test --lib server_mode_poll -- --ignored --nocapture
```

`server_mode_poll_reports_a_remote_write` (`src/beads/watcher/mod.rs`) needs
`dolt` and `bd` on `PATH` and takes about 20 s. It starts a throwaway
`dolt sql-server` on a free loopback port (private `DOLT_ROOT_PATH`,
data in a temp dir), creates two bd workspaces in server mode on the same
database, and checks that a write through the second one reaches the
first one's watcher through the 5 s server poll alone: a
`delta` batch within the poll interval, and nothing from polls
that find no change. Run it after touching the watcher's poll,
`read_issues_via_bd` or server-mode detection.

`http_poll_reports_a_write_from_another_client` does the same for a
`bd connect` workspace (bd ≥ 1.5 and `dolt`, about 6 s): a server
workspace on bd's own Dolt server, `bd serve --addr 127.0.0.1:<port>` in
front of it, a second folder connected to that URL; a `bd create` in the
server workspace must reach the client's watcher through the HTTP poll.
`http_clients_see_each_others_claims` uses the same pair: one client
claims an issue, the other's `bd update --assignee` comes back as
`ClaimHeld` (the «Take over» toast), and with `take_over` it goes
through and the server keeps it. Both run in the e2e workflow's sync
job; locally they need `COLLIER_BD_PATH` pointing at bd 1.5.

To check the same path in the running app: start a `dolt sql-server` the
same way, `bd init --server --external --server-host 127.0.0.1
--server-port <port>` in a scratch directory, open that directory in
Collier, then `bd update` the issue from a second workspace initialized
with `--database <name>`. The list follows within about 5 s.

The `sync_round_trip_*` tests (`src/beads/sync.rs`) drive `bd_sync_run`
against real remotes. They need `bd` (and `git`) on `PATH`; the last two
also need the `dolt` CLI and skip without it. Each takes 5–10 s:

- `…_over_a_file_remote`: two embedded workspaces share a `file://` Dolt
  remote; push, sync, pull and a conflicting edit (settled with
  `PullTakeRemote` when bd halts on it), both clones converge.
- `…_over_a_git_remote`: Dolt data on `refs/dolt/data` of a bare git
  repository; the second clone is set up through `bd_setup_run`
  (`bd bootstrap`). Also pins the "git remote has no branches" error the
  sync view turns into a hint.
- `…_over_a_dolt_server`: a throwaway `dolt sql-server` with remotesapi
  (like dolt.example.com), credentials only in `.beads/.env`; a wrong
  password must fail with the text the credentials hint matches.
- `…_settles_conflicts_on_server_storage`: bd on a Dolt SQL server; a
  delete-vs-edit conflict halts `bd sync`, `PullTakeRemote` settles it
  through the Dolt CLI.

The E2E workflow runs them on every PR. Locally, run them after touching
the sync commands or when bumping bd (`bd sync`'s exit codes and JSON are
the contract). Unset `BD_SYNC_REMOTE` first, or `bd init` clones that
remote instead of creating a scratch database:

```bash
unset BD_SYNC_REMOTE
cd src-tauri
cargo test --lib sync_round_trip -- --ignored --nocapture
```

`embedded_writes_are_reported` (`src/beads/watcher/mod.rs`) needs `bd` on
`PATH` and takes about 25 s. It initializes an embedded bd workspace in a
temp dir and checks the Dolt manifest signal: `bd comments add` (which
leaves `.beads/last-touched` alone) arrives as a `delta` batch
with the new `comment_count`, a gate (hidden from `bd list --all`) as
a `store` batch, and neither the watcher's own `bd list` nor the
reads the views refetch trigger anything further. Run it after touching
the watcher's change signals:

```bash
cd src-tauri
cargo test --lib embedded_writes -- --ignored --nocapture
```

## End-to-end: simulated agents

`tests/e2e/c9-simulated-agents.spec.ts` plays a coding agent against
the E2E fixture while Collier is open: `bd` calls with
`BD_ACTOR=agent-sim` claim an issue, label it `human`, then close it,
and the spec waits for each step to show in the Agents view, «Needs
you» and the timeline, with no click in between. Follow it for new
agent features: drive bd from the test process, assert what the
person sees, and put the issue back in `after` so the fixture's
status counts stay the same for the other specs.

## Adding New Command Mocks

When adding new Tauri commands, update `src/test/setup.ts`:

```typescript
vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    // ... existing mocks
    myNewCommand: vi.fn().mockResolvedValue({ status: 'ok', data: null }),
  },
}))
```

## Best Practices

| Do                                    | Don't                         |
| ------------------------------------- | ----------------------------- |
| Mock Tauri commands in setup.ts       | Call real Tauri APIs in tests |
| Use `vi.mocked()` for type-safe mocks | Use untyped mock assertions   |
| Test user-visible behavior            | Test implementation details   |
| Use `tempfile` for Rust file tests    | Write to real file system     |

## Visual regression

`tests/e2e/v1-visual.spec.ts` runs in the E2E suite. It takes screenshots of ten views in light and dark and of two views in German and French, and compares each with `tests/e2e/visual-reference/<name>.png` (pixelmatch, threshold 0.1). More than 0.5 % changed pixels fails the spec; below that are relative times and the clock.

- Every screenshot and every diff image lands in `tests/e2e/visual-output/`; CI uploads it as the `visual-1`/`visual-2` artifact.
- A missing reference only warns. To add a view or accept an intended change, download the artifact of the PR's run and commit the images into `visual-reference/`. Only the CI image counts: fonts and the workspace path in the title bar differ on other machines.
- `VISUAL_UPDATE=1` writes the references directly (for a run on the CI image).
