# Static Analysis

All static analysis tools configured in this app and how to use them.

## Quick Reference

| Tool           | Purpose                          | Command                  | In check:all |
| -------------- | -------------------------------- | ------------------------ | ------------ |
| TypeScript     | Type checking                    | `bun run typecheck`      | Yes          |
| ESLint         | Syntax, style, TS rules          | `bun run lint`           | Yes          |
| Prettier       | Code formatting                  | `bun run format:check`   | Yes          |
| ast-grep       | Architecture patterns            | `bun run ast:lint`       | Yes          |
| React Compiler | Automatic memoization            | Build-time               | Yes          |
| cargo fmt      | Rust formatting                  | `bun run rust:fmt:check` | Yes          |
| clippy         | Rust linting                     | `bun run rust:clippy`    | Yes          |
| Vitest         | Frontend tests + coverage floors | `bun run test:coverage`  | Yes          |
| cargo test     | Rust tests                       | `bun run rust:test`      | Yes          |
| knip           | Unused code detection            | `bun run knip`           | Yes          |
| jscpd          | Duplicate code detection         | `bun run jscpd`          | Yes          |
| Bundle budgets | Gzipped bundle-size limits       | `bun run build:analyze`  | No (Quality) |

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

### jscpd

Detects duplicated code blocks (≥ 10 lines, ≥ 50 tokens; tests and
`src/components/ui/` are excluded). Part of `check:all` with threshold 0:
any new clone fails it. Extract the shared part instead (style objects go
to `src/lib/form-styles.ts`, queries to a hook in `src/hooks/`).

```bash
bun run jscpd
```

Use the `/cleanup` command for guided analysis and cleanup of both knip and jscpd findings.

### Bundle-size budgets

`bun run build:analyze` builds the frontend with the bundle visualizer
(`dist/stats.json`) and runs `scripts/check-bundle-size.js`, which fails when
a gzipped budget is exceeded: initial payload 425 KB, total 450 KB, single
chunk 300 KB. The budgets sit about 25 % above the v0.2.0 baseline
(340 / 341 / 223 KB). Raise them deliberately, in the PR that causes the
growth, and say why.

`bun run quality` runs knip, jscpd and the bundle check in one go.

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
