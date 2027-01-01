# Static Analysis

All static analysis tools configured in this app and how to use them.

## Quick Reference

| Tool           | Purpose                          | Command                   | In check:all |
| -------------- | -------------------------------- | ------------------------- | ------------ |
| TypeScript     | Type checking                    | `bun run typecheck`       | Yes          |
| ESLint         | Syntax, style, TS rules          | `bun run lint`            | Yes          |
| Prettier       | Code formatting                  | `bun run format:check`    | Yes          |
| ast-grep       | Architecture patterns            | `bun run ast:lint`        | Yes          |
| React Compiler | Automatic memoization            | Build-time                | Yes          |
| cargo fmt      | Rust formatting                  | `bun run rust:fmt:check`  | Yes          |
| clippy         | Rust linting                     | `bun run rust:clippy`     | Yes          |
| Vitest         | Frontend tests + coverage floors | `bun run test:coverage`   | Yes          |
| cargo test     | Rust tests                       | `bun run rust:test`       | Yes          |
| knip           | Unused code detection            | `bun run knip`            | Yes          |
| knip (prod.)   | Code only tests use              | `bun run knip:production` | Yes          |
| jscpd          | Duplicate code detection         | `bun run jscpd`           | Yes          |
| jscpd (tests)  | Duplication in tests (ratchet)   | `bun run jscpd:tests`     | Yes          |
| Bundle budgets | Gzipped bundle-size limits       | `bun run build:analyze`   | No (Quality) |

## Running All Checks

```bash
bun run check:all    # Must pass before commits
bun run fix:all      # Auto-fix what can be fixed
```

## Tool Details

### ESLint

Handles syntax, style, and TypeScript-specific rules.

```bash
bun run lint        # Check for issues
bun run lint:fix    # Auto-fix issues
```

Configuration in `eslint.config.js`.

### Accessibility

Two checks, both part of `check:all`:

- **jsx-a11y** (`eslint-plugin-jsx-a11y-x`, the eslint-community fork that
  supports ESLint 10) runs its recommended rules on every component outside
  tests. Two changes: `no-autofocus` is off (focus moves into an editor the
  user just opened), and `role="list"` on `ul`/`ol` is allowed, because WebKit
  drops list semantics from a list without bullets. A rule that is wrong for
  one element (ARIA 1.3 `aria-description`, a focusable `separator` used as a
  splitter, a backdrop click next to Escape) gets an `eslint-disable-next-line`
  with the reason.
- **axe-core** in component tests: `axeViolations(document.body)` from
  `src/test/axe.ts` returns the violations as readable lines; tests assert
  `toEqual([])` so a failure names the rule and the element. It runs in the
  loaded state of the list, board, status, gates, graph, sidebar, preferences
  and diagnostics. Rules that need layout or colours (contrast, target size)
  are off in jsdom.

Add an `axeViolations` check to the test of any new view or dialog.

### Prettier

Consistent code formatting.

```bash
bun run format:check   # Check formatting
bun run format         # Fix formatting
```

Configuration in `prettier.config.js`.

### ast-grep

Enforces architectural patterns ESLint can't detect. Catches violations like Zustand destructuring and hooks in wrong directories.

```bash
bun run ast:lint    # Scan for violations
bun run ast:fix     # Auto-fix where possible
```

**Key rules:**

- No Zustand destructuring (causes render cascades)
- Hooks must be in `hooks/` directory
- No store subscriptions in `lib/`
- No `===`/`!==` null/undefined checks on optional binding fields (`field?: T | null`, use `== null`)

See [writing-ast-grep-rules.md](./writing-ast-grep-rules.md) for creating new rules.

### React Compiler

Handles memoization automatically at build time. You do **not** need to manually add:

- `useMemo` for computed values
- `useCallback` for function references
- `React.memo` for components

The compiler analyzes code and adds memoization where beneficial.

**Note:** The `getState()` pattern is still critical - it avoids store subscriptions, not memoization. See [state-management.md](./state-management.md).

### Rust Tooling

```bash
bun run rust:fmt:check   # Check formatting
bun run rust:fmt         # Fix formatting
bun run rust:clippy      # Lint with clippy
bun run rust:clippy:fix  # Auto-fix clippy warnings
bun run rust:test        # Run Rust tests
```

### knip

Detects unused files, exports and dependencies. Part of `check:all`; any
finding fails it. Configuration hints (stale `ignore` entries in
`knip.json`) fail it too (`--treat-config-hints-as-errors`), so the config
never drifts from the code.

```bash
bun run knip
```

Fix a finding by deleting the unused code. Only add an `ignore` entry for
code that is used in a way knip cannot see, with the reason in the PR.

`bun run knip:production` (also in `check:all`) analyses only production
code: patterns in `knip.json` that end in `!`, without tests. It finds code
and dependencies that only tests still use. Test-only helpers that must stay
exported (`reset…ForTests`) carry an `@internal` JSDoc tag, which production
mode ignores; `src/test/**` is excluded with `!src/test/**!`. The vendored
shadcn kit in `src/components/ui/` keeps its full export surface
(`ignoreIssues` → `exports`), but an unused kit _file_ is still reported.

### jscpd

Detects duplicated code blocks (≥ 10 lines, ≥ 50 tokens; tests and
`src/components/ui/` are excluded). Part of `check:all` with threshold 0:
any new clone fails it. Extract the shared part instead (style objects go
to `src/lib/form-styles.ts`, queries to a hook in `src/hooks/`).

```bash
bun run jscpd
```

Tests get their own run, `bun run jscpd:tests` (`.jscpd.tests.json`). Test
fixtures repeat a lot, so instead of zero clones it uses a ratchet: the share
of duplicated lines must stay under `threshold` (11.5 %; baseline 15.12.2026:
10.84 %, 326 clones). When a cleanup lowers the share, lower the threshold
with it; never raise it to make a PR pass. (Deleting tests without
duplicates raises the share; that is the one reason to reset the baseline.)

Use the `/cleanup` command for guided analysis and cleanup of both knip and jscpd findings.

### Bundle-size budgets

`bun run build:analyze` builds the frontend with the bundle visualizer
(`dist/stats.json`) and runs `scripts/check-bundle-size.js`, which fails when
a gzipped budget is exceeded: initial payload 425 KB, total 580 KB, single
chunk 300 KB. The budgets started about 25 % above the v0.2.0 baseline
(340 / 341 / 223 KB); the total went from 450 to 500 KB with v0.5.0
(453 KB), to 540 KB with the issue tabs of Tempo-01 (501 KB), and to
580 KB with the agent cockpit of wave 2027 (542 KB); new
tool views load lazily so the initial payload stays under 425 KB. Raise them deliberately, in the PR that causes the
growth, and say why.

`bun run quality` runs both knip modes, both jscpd runs and the bundle check in one go. Locally, `BUNDLE_BASELINE=path/to/bundle-size.json bun run build:analyze` compares against a saved build.

## CI Integration

`check:all` runs in CI. Ensure it passes locally before pushing:

```bash
bun run check:all
```

The **Quality** workflow (`.github/workflows/quality.yml`) runs knip, jscpd
and the bundle budgets on every PR, on pushes to `main`, weekly (Monday
05:17 UTC) and on demand. It writes a Markdown report to the job summary,
uploads `quality-reports` (knip report, jscpd JSON/console report,
`stats.json`) and fails on any finding. The weekly run catches drift on
`main` from tool or dependency updates between PRs.

Each run also uploads `bundle-size` (`dist/bundle-size.json`, gzipped bytes
per chunk). On a PR, the workflow downloads it from the last successful
Quality run on `main` and passes it as `BUNDLE_BASELINE`; the job summary
then shows the delta per chunk, and growth of the total above 5 % adds a
warning annotation (the absolute budgets still decide pass or fail).

`check:all (bun + rust)` and `quality (knip, jscpd, bundle)` are meant to
be required status checks on `main` (repository ruleset).

The `actionlint` CI job lints every workflow in `.github/workflows/` with
[actionlint](https://github.com/rhysd/actionlint) (which runs shellcheck on
each `run:` script) and shellchecks the scripts of the composite actions in
`.github/actions/`. It is not part of `check:all`; after editing CI files,
run it locally (`brew install actionlint shellcheck`):

```bash
actionlint && shellcheck .github/actions/*/*.sh
```

## Adding New Rules

**ESLint:** Add rules to `eslint.config.js`

**ast-grep:** Create YAML files in `.ast-grep/rules/`. See [writing-ast-grep-rules.md](./writing-ast-grep-rules.md).

**Prettier:** Modify `prettier.config.js`
