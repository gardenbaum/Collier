# Collier

Collier is a cross-platform desktop app for **[Beads](https://github.com/gastownhall/beads)** (`bd`), the issue tracker that humans and AI coding agents share. It shows the same issues your agents read and write, updates live while they work, and lets you triage, edit and plan without leaving the keyboard.

Built with Tauri v2, Rust, React and TypeScript. Every read and write goes through the `bd` CLI, so Collier never drifts from what your agents see.

## Features

**Issues**

- Virtualized issue list with sorting and combined filters (status, priority, type, labels, assignee)
- Inline editing, bulk close, label, prioritise and assign
- Detail drawer with description, notes, design, acceptance criteria, comments, history and dependencies; take over an issue in one click
- Descriptions and notes rendered as Markdown (GitHub flavour: tables, task lists, code)
- `collier://issue/<id>?repo=<path>` links open an issue, switching to its workspace; copy one from the detail view
- Create issues with a parent, add children from the epic view
- Custom statuses, labels and assignees as bd defines them

**Planning views**

- Epic tree, dependency graph, ready and blocked work, search
- Gates (resolve them from the app), swarms, status overview, worktrees

**Live data and sync**

- Live updates from the file watcher (embedded storage) or from a Dolt server, which Collier checks every 2 seconds by table hash (less often while the window is in the background or hidden)
- Warns when the installed bd or the workspace schema is newer than Collier supports
- Works with every bd storage and sync setup: local files, git remote refs, Dolt remotes, embedded Dolt and Dolt server
- Pull, push and sync with conflict handling; set up a freshly cloned repository in one step

**Workspace and keyboard**

- Open, switch and close workspaces from the title bar, menu or command palette
- Command palette (`Cmd/Ctrl+K`), keyboard navigation, a global quick pane
- Raw `bd` command panel for everything else

**App**

- English, German and French
- Light and dark theme, native menus, notifications
- Signed in-app updates from GitHub Releases; installers for macOS (Apple silicon), Windows and Linux

## Stack

| Layer    | Technologies                                                |
| -------- | ----------------------------------------------------------- |
| Frontend | React 19, TypeScript 6, Vite 8                              |
| UI       | shadcn/ui, Tailwind CSS 4, Radix, Lucide                    |
| State    | Zustand 5, TanStack Query 5, TanStack Virtual               |
| Backend  | Tauri 2, Rust, the `bd` CLI                                 |
| Testing  | Vitest 5, Testing Library, WebdriverIO + tauri-driver (E2E) |
| Quality  | ESLint, Prettier, ast-grep, knip, jscpd, clippy, rustfmt    |

Architecture, patterns and conventions for contributors (human or AI agent) are in [AGENTS.md](AGENTS.md) and [docs/developer/](docs/developer/).

## Getting Started

### Prerequisites

- **Node.js** ≥ 20 (`node -v`) — required by the Vite/vitest toolchain
- **[Bun](https://bun.sh)** ≥ 1.2 — used for installs, scripts and the
  CI quality gate (`bun install`, `bun run ...`). This project does not
  use `npm`.
- **Rust** stable (≥ 1.82) — install via [rustup](https://rustup.rs/).
  `rust-toolchain.toml` pins the exact toolchain (kept current by Dependabot).
- **Platform Tauri v2 build dependencies** — see
  <https://tauri.app/start/prerequisites/> for the current list. The CI
  workflow installs the Linux set on every run; locally you need them
  too:
  - **macOS**: `xcode-select --install`
  - **Windows**: [Microsoft C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/)
    plus the WebView2 runtime
  - **Linux**: `build-essential`, `libssl-dev`, `pkg-config`,
    `libgtk-3-dev`, `libwebkit2gtk-4.1-dev`,
    `libjavascriptcoregtk-4.1-dev`, `libsoup-3.0-dev`, `librsvg2-dev`,
    `libxdo-dev`

### Quick Start

```bash
git clone https://github.com/gardenbaum/Collier.git
cd Collier
bun install
bun run dev          # starts Vite + opens Tauri dev window
```

`bun run dev` launches Vite on `http://localhost:1420` and starts the
Tauri shell. TypeScript, Rust and tauri-specta bindings are all wired
through the same command.

### Development Commands

| Command                 | What it does                                                     |
| ----------------------- | ---------------------------------------------------------------- |
| `bun run dev`           | Vite dev server + `tauri dev` window                             |
| `bun run build`         | Type-check + production Vite build (frontend only)               |
| `bun run tauri:dev`     | Tauri dev window (same as `bun run dev`)                         |
| `bun run tauri:build`   | Local Tauri bundle for the current platform                      |
| `bun run check:all`     | **Single quality gate** — see below                              |
| `bun run fix:all`       | Auto-fix the lintable subset (eslint, prettier, rustfmt, clippy) |
| `bun run test:run`      | Vitest unit suite                                                |
| `bun run test:coverage` | Vitest with V8 coverage report (thresholds enforced)             |
| `bun run rust:test`     | `cargo test` for the Rust crate                                  |
| `bun run knip`          | Detect unused files / exports                                    |
| `bun run jscpd`         | Detect duplicated code                                           |

The quality gate `bun run check:all` runs, in order: typecheck, ESLint
(`--max-warnings 0`), ast-grep, Prettier (`--check`), knip (also
`--production`), jscpd (source and tests), rustfmt (`--check`),
`cargo clippy -- -D warnings`, Vitest with coverage, and `cargo test`.
It MUST exit 0 on every PR and before any release; the release
workflow gates on it.

### Building a Local Bundle

```bash
bun install
bun run tauri:build
```

This produces a platform-specific bundle in `src-tauri/target/release/bundle/`:

- **macOS**: `.app` and `.dmg`
- **Windows**: `.msi`
- **Linux**: `.AppImage` (and `.deb` if `dpkg` is available)

Signing and notarization are not configured for local builds — see the
Release section below for the GitHub Actions path.

### Continuous Integration

Every PR and every push to `main` runs `.github/workflows/ci.yml`:

- **`check`** — `bun run check:all` on `ubuntu-latest` (typecheck, lint,
  format, rustfmt, clippy, vitest, cargo test).
- **`actionlint`** — actionlint + shellcheck on every workflow and the
  composite-action scripts in `.github/actions/`.
- **`changes`** — classifies the PR's changed files (and its labels) so
  the expensive jobs below only run when they can find something.
- **`e2e`** — the shared Xvfb + tauri-driver + WebdriverIO harness
  (`.github/workflows/e2e.yml`). Skipped on PRs that only touch docs,
  Markdown or `.beads/`.
- **`build-check`** (PRs only) — `bun run tauri:check` (full Rust
  compile + frontend bundle, but no platform installer) on
  `macos-latest` and `windows-latest`. Catches MSVC / universal-binary /
  webkit2gtk surprises before merge. Runs only when the PR changes the
  native side (`src-tauri/`, Cargo files, `ci.yml`, `.github/actions/`)
  or carries the `full-build` label (add it, then push or re-run CI).
  New pushes to a PR cancel the previous, still-running CI run.
- **`build-bundles`** — full `tauri-action` matrix on push to `main`
  only (`.dmg`, `.msi`, `.AppImage`). Bundles are uploaded as
  90-day workflow artifacts (`collier-macos`, `collier-windows`,
  `collier-linux`) so maintainers can grab an internal build without
  cutting a tag. Skipped on PRs because PR builds have no signing
  keys and would waste ~30 minutes of CI per platform.

For ad-hoc cross-platform smoke tests between tags, dispatch
**`.github/workflows/build.yml`** from the Actions tab with a
`platforms` input (e.g. `macos,windows`).

### Release Process

`.github/workflows/release.yml` (started by `bun run release`, a pushed
`v*` tag or `workflow_dispatch`) first runs `bun run check:all` and the
E2E suite, then builds per-platform bundles with
[`tauri-action`](https://github.com/tauri-apps/tauri-action) into a
draft GitHub Release that is published once every platform succeeded.

1. **One-time repository setup** — add the secrets listed below under
   _Required GitHub Actions secrets_.
2. **Release** from an up-to-date `main` with one command:

   ```bash
   bun run release v0.x.y   # add --dry-run to only print the plan
   ```

   It bumps `package.json`, `src-tauri/tauri.conf.json`,
   `src-tauri/Cargo.toml` and `src-tauri/Cargo.lock`, commits them as
   `chore: release v0.x.y`, pushes `main` and starts the release
   workflow with `gh workflow run`. Untracked files do not block it.

3. **Wait for the workflow** — once every platform build succeeded it
   publishes the release. Existing users receive the new version via
   the Tauri updater on their next launch.

#### Required GitHub Actions secrets

| Secret name                          | Purpose                                                                                       |
| ------------------------------------ | --------------------------------------------------------------------------------------------- |
| `TAURI_PRIVATE_KEY`                  | Content of the signing key generated by `tauri signer generate` (see below).                  |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Password that protects `TAURI_PRIVATE_KEY`. Leave empty if you generated the key without one. |
| `GITHUB_TOKEN`                       | Provided automatically by GitHub Actions; used to create the Release and upload assets.       |

These are mapped to the env vars that `tauri-action` expects inside
`.github/workflows/release.yml`:

```yaml
env:
  TAURI_SIGNING_PRIVATE_KEY: ${{ secrets.TAURI_PRIVATE_KEY }}
  TAURI_SIGNING_PRIVATE_KEY_PASSWORD: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD }}
```

#### Generating the updater key pair

The Tauri updater signs each release so that existing installations
can verify the update before applying it. The key pair is generated
once and the **private key never leaves CI**:

```bash
# Locally, with @tauri-apps/cli installed (or via `bunx`):
bunx @tauri-apps/cli signer generate -w ~/.tauri/collier.key
# → saves the private key to ~/.tauri/collier.key (or your chosen path)
# → prints the public key on stdout
```

1. Copy the entire contents of `~/.tauri/collier.key` into the
   `TAURI_PRIVATE_KEY` GitHub secret (Settings → Secrets and variables
   → Actions → _New repository secret_).
2. If you set a password during generation, store it in
   `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
3. Copy the printed public key into
   `src-tauri/tauri.conf.json` under `plugins.updater.pubkey`.
   The public key is safe to commit.

The endpoint `plugins.updater.endpoints` must point at the same
GitHub Releases path the workflow uses (`includeUpdaterJson: true`
emits `latest.json` next to the platform bundles). For a fork, update
both the endpoint URL and the bundle `publisher`/`identifier` fields
to match the new repository.

See [docs/developer/releases.md](docs/developer/releases.md#release-process)
for what the command checks and how to recover from a failed step.

### Auto-Update System

The app checks for updates 5 seconds after launch by fetching
`latest.json` from the endpoint configured in
`tauri.conf.json` and verifying the signature against the bundled
public key. If a valid newer release is found, the user is prompted
to download and install it, then optionally restart. A manual check
is also available via the _App → Check for Updates_ menu item and the
_Check for Updates_ command in the command palette.

See [docs/developer/releases.md](docs/developer/releases.md) for the
implementation details and the upstream-updater-flow diagram.

## Documentation

- **[Developer Docs](docs/developer/)** - Architecture, patterns, and detailed guides
- **[User Guide](docs/userguide/)** - How to use Collier
- **[CONTRIBUTING.md](CONTRIBUTING.md)** - Setup, branch / commit / PR conventions, quality-gate requirements
- **[CHANGELOG.md](CHANGELOG.md)** - Release notes (Keep a Changelog format)
- **[SECURITY.md](SECURITY.md)** - Vulnerability reporting and security model

## Issue & PR Templates

When opening an issue or PR, GitHub will offer these templates
automatically:

- **Bug report** (`.github/ISSUE_TEMPLATE/bug_report.md`) — reproduction steps, environment, logs
- **Feature request** (`.github/ISSUE_TEMPLATE/feature_request.md`) — use case, proposed behaviour, scope
- **Pull request** (`.github/PULL_REQUEST_TEMPLATE.md`) — checklist for tests, `bun run check:all`, coverage

## License

[MIT](LICENSE.md)

---

Built with [Tauri](https://tauri.app) | [shadcn/ui](https://ui.shadcn.com) | [React](https://react.dev)
