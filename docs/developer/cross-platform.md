# Cross-Platform Development

This app supports macOS, Windows, and Linux. This guide covers platform-specific patterns, utilities, and configuration.

## Overview

| Platform | Title Bar         | Window Controls | Decorations |
| -------- | ----------------- | --------------- | ----------- |
| macOS    | Custom + vibrancy | Left (traffic)  | Hidden      |
| Windows  | Custom            | Right           | Hidden      |
| Linux    | Native + toolbar  | Native          | Visible     |

**Design decisions:**

- macOS is the primary development target
- No Windows code signing (configure your own certificates)
- Linux uses native decorations for desktop environment compatibility
- Keyboard shortcuts use `mod+` prefix (Cmd on macOS, Ctrl elsewhere)

## Platform Detection

### Frontend (React)

Use the platform hook for UI decisions:

```typescript
import { usePlatform, getPlatform } from '@/hooks/use-platform'

// In components
function MyComponent() {
  const platform = usePlatform()

  if (platform === 'macos') {
    return <MacOSSpecificUI />
  }
  // ...
}

// In callbacks or non-hook contexts
function handleAction() {
  const platform = getPlatform()
  // ...
}
```

Compare the result (`usePlatform() === 'macos'`) where a component needs a
platform check.

### Backend (Rust)

Use conditional compilation for platform-specific code:

```rust
// Compile-time checks (preferred for performance)
#[cfg(target_os = "macos")]
fn macos_only() {
    // Only compiled on macOS
}

#[cfg(target_os = "windows")]
fn windows_only() {
    // Only compiled on Windows
}

#[cfg(target_os = "linux")]
fn linux_only() {
    // Only compiled on Linux
}

// Runtime checks (for dynamic behavior)
if cfg!(target_os = "macos") {
    // macOS runtime behavior
}
```

## Title Bar Architecture

The title bar system uses platform detection to render appropriate controls:

```
TitleBar.tsx (router)
├── macOS: MacOSWindowControls (left) + TitleBarContent
├── Windows: TitleBarContent + WindowsWindowControls (right)
└── Linux: LinuxTitleBar (toolbar only, no window controls)
```

### Testing Other Platforms

In development, use the `forcePlatform` prop to preview other platform layouts:

```tsx
// Only works in development builds
<TitleBar forcePlatform="windows" />
<TitleBar forcePlatform="linux" />
```

### Custom Title Bars

If building custom title bars, use the shared components:

```tsx
import {
  TitleBarLeftActions,
  TitleBarRightActions,
  TitleBarTitle,
} from '@/components/titlebar'

function CustomTitleBar() {
  return (
    <div data-tauri-drag-region className="...">
      <TitleBarLeftActions />
      <TitleBarTitle title="My App" />
      <TitleBarRightActions />
    </div>
  )
}
```

## Path Handling

Windows uses backslashes (`\`) in paths, but the frontend expects forward slashes (`/`). Normalize paths when sending from Rust to React:

```rust
#[tauri::command]
fn get_file_path() -> String {
    let path = some_path();
    // Converts "C:\Users\foo\file.txt" to "C:/Users/foo/file.txt"
    path.to_string_lossy().replace('\\', "/")
}
```

The frontend can then use paths consistently:

```typescript
// Works on all platforms
const parts = filePath.split('/')
```

## Tauri Configuration

Tauri v2 automatically merges platform-specific config files using [JSON Merge Patch](https://datatracker.ietf.org/doc/html/rfc7396).

### Config Files

```
src-tauri/
├── tauri.conf.json         # Base config (safe defaults)
├── tauri.macos.conf.json   # macOS overrides
├── tauri.windows.conf.json # Windows overrides
└── tauri.linux.conf.json   # Linux overrides
```

### Key Differences

**Base config** (`tauri.conf.json`):

```json
{
  "app": {
    "windows": [
      {
        "decorations": true,
        "transparent": false
      }
    ]
  }
}
```

**macOS** (`tauri.macos.conf.json`):

```json
{
  "app": {
    "windows": [
      {
        "decorations": false,
        "transparent": true,
        "windowEffects": {
          "effects": ["hudWindow"]
        }
      }
    ]
  }
}
```

**Windows** (`tauri.windows.conf.json`):

```json
{
  "app": {
    "windows": [
      {
        "decorations": false,
        "transparent": false
      }
    ]
  }
}
```

**Linux** (`tauri.linux.conf.json`):

```json
{
  "app": {
    "windows": [
      {
        "decorations": true,
        "transparent": false
      }
    ]
  }
}
```

### Important: JSON Merge Patch Behavior

JSON Merge Patch **replaces arrays entirely**, not element-by-element. Each platform config must include the **complete** `windows` array with all properties, not just overrides.

## Building for Each Platform

### Development

```bash
# Runs on current platform
bun run dev
```

### Production Builds

Builds are platform-specific. You can only build for your current OS (cross-compilation requires additional setup):

```bash
# Build for current platform
bun run build
```

### CI/CD Builds

Three GitHub Actions workflows cover the cross-platform build story, plus
a helper that reruns jobs GitHub never gave a runner:

#### `ci.yml` — runs on every PR and push to `main`

| Job             | Trigger             | Runner(s)                        | Purpose                                                                               |
| --------------- | ------------------- | -------------------------------- | ------------------------------------------------------------------------------------- |
| `check-*`       | PR + push           | `ubuntu-latest`                  | `check:frontend` and `check:rust` in parallel; `check` gates on both (required check) |
| `actionlint`    | PR + push           | `ubuntu-latest`                  | actionlint + shellcheck on all workflows and composite-action scripts                 |
| `changes`       | PR + push           | `ubuntu-latest`                  | Classifies changed files and labels; gates `e2e` and `build-check` on PRs             |
| `e2e`           | PR + push           | (reusable `e2e.yml`)             | Xvfb + tauri-driver + WebdriverIO smoke suite; skipped on docs-only PRs               |
| `e2e-windows`   | PR + push           | (reusable `e2e-windows.yml`)     | 14 specs on WebView2 via tauri-driver + msedgedriver; not a required check            |
| `build-check`   | PR, native changes  | `macos-latest`, `windows-latest` | `bun run tauri:check` (compile + link, no bundle)                                     |
| `build-bundles` | push to `main` only | macOS / Windows / Linux matrix   | Full `tauri-action` builds; uploads `.dmg` / `.msi` / `.AppImage` as 90-day artifacts |

PRs pay the cheap cost (`build-check` only, ~5 min per platform), and only
when they touch the native side: `src-tauri/`, Cargo files, `rust-toolchain`,
`ci.yml` or `.github/actions/`. Frontend-only PRs skip it because the web
bundle is the same on every OS and Linux already builds it in `check` and
`e2e`. To force the macOS/Windows check on any PR, add the `full-build`
label and push or re-run the workflow. A new push to a PR cancels the
previous run. The former `rust-check.yml` (`cargo check` + `cargo test --lib`)
was removed: `check:all` already runs `cargo clippy --all-targets` and
`cargo test`.
Main pushes skip `build-check` (`build-bundles` compiles the same code) and
pay the full matrix (`build-bundles`, ~15-20 min per platform
when the cache is cold) and get the bundles as downloadable workflow
artifacts.

PR speed rules (keep them when you add jobs):

- `build-check` waits only for `changes`, not for `check`: the repository
  is public, so parallel runners are free, and the verdict comes sooner.
- `build-check` and `build-bundles` share one Rust cache per OS
  (`shared-key: release-build`); main saves it, PRs only restore it.
- Every other `rust-cache` step saves on `main` only (`save-if`), so PR
  caches don't evict main's from the 10 GB quota. The `sync` job in
  `e2e.yml` restores the cache of `check-rust` (`shared-key: check`).
- `check:all` runs as two parallel jobs (`check:frontend`, `check:rust`);
  the job `check` (name `check:all (bun + rust)`, required by the
  ruleset) only collects their verdict. Don't rename it.
- The E2E suite runs in two shards (`wdio --shard`), each on its own
  runner with its own fixtures. A new spec lands in one of the halves
  automatically.
- `e2e-windows.yml` runs the specs that need no Unix paths, `bd` calls
  from the spec, second workspaces or remotes on `windows-latest`. msedgedriver
  must match the runner's WebView2 runtime (not the Edge browser, whose
  version can differ), so the job reads the runtime version from the registry
  and fetches that driver on every run. The build adds
  `src-tauri/tauri.e2e-windows.conf.json`, which opens a WebView2 debugging
  port (`--remote-debugging-port=0`): wry's own browser arguments replace
  the environment variable msedgedriver would use, so without it no session
  starts. The quick pane takes the main window's browser arguments, because
  all WebView2 windows of a process share one environment. The fixture lives under `$RUNNER_TEMP`; the
  specs get it through `E2E_FIXTURE_DIR`. A spec that only works on Linux
  stays out of the list in the workflow.
- `e2e.yml` runs the bd/Dolt sync round trips as their own `sync` job in
  parallel with the GUI suite, and caches the 1200-issue perf fixture
  under the hash of `scripts/make-large-fixture.sh` and `BEADS_VERSION`.
  Changing the seeder rebuilds it once.
- `.github/actions/setup-linux-deps` caches the downloaded `.deb` files
  per runner image and package set (saved on `main` only), so a slow
  Ubuntu mirror no longer stalls the Linux jobs.

#### `build.yml` — manual `workflow_dispatch`

Dispatch from the Actions tab with a `platforms` input (e.g.
`macos,windows`) to build internal bundles between tags. Useful when
you want to grab a `.dmg` to test locally without cutting a release.

#### `release.yml` — tag-driven

The original release workflow (`v*` tag or `workflow_dispatch` with a
`version` input). Builds signed bundles and publishes a draft GitHub
Release using the `TAURI_PRIVATE_KEY` secret. See
`docs/developer/releases.md` for the full release-pipeline document.

#### `rerun-stranded-jobs.yml` — automatic rerun on macOS capacity gaps

GitHub's hosted macOS arm64 pool (`macos-latest`, `macos-15`, `macos-26`)
sometimes has no free VM. After ~15 min in the queue such a job is
cancelled with "The job was not acquired by Runner of type hosted even
after multiple attempts" and the run turns red without testing anything.
This workflow runs when `CI` or `Release Collier` completes and calls
"Re-run failed jobs" if every failed or cancelled job of that attempt
carries this annotation; real failures and manual cancellations are left
alone. It reruns at most twice (up to attempt 3). A PR check that turned
red only because of a capacity gap therefore restarts by itself: wait
for the new attempt instead of rerunning manually.

#### Per-platform output

| Platform | Runner           | Output                 |
| -------- | ---------------- | ---------------------- |
| macOS    | `macos-latest`   | `.dmg` + `.app` bundle |
| Windows  | `windows-latest` | `.msi` installer       |
| Linux    | `ubuntu-22.04`   | `.AppImage`            |

### Linux Dependencies

Linux builds require additional system libraries:

```bash
sudo apt-get update
sudo apt-get install -y \
  libwebkit2gtk-4.1-dev \
  libappindicator3-dev \
  librsvg2-dev \
  patchelf
```

In CI every Linux job installs them through the composite action
`.github/actions/setup-linux-deps` (Tauri build set plus an
`extra-packages` input). It retries flaky mirrors, restores the Ubuntu
archive sources when a runner image boots without them, and fails with an
explicit error if the archive is still unreachable. Add new Linux packages
there instead of a separate `apt-get` step.

## CSS Considerations

### Windows Drag Regions

Windows requires an additional CSS rule for drag regions to work with touch/pen input:

```css
*[data-tauri-drag-region] {
  app-region: drag;
}
```

This is already included in the app's global styles.

### GPU Acceleration

For opacity transitions on Windows title bars, use `transform-gpu` to fix WebKit rendering quirks:

```tsx
<div className="transform-gpu transition-opacity" />
```

## Best Practices

1. **Test with `forcePlatform`** - Verify layouts for all platforms during development
2. **Use platform strings** - Never hardcode platform-specific labels
3. **Normalize paths** - Always convert Windows paths before sending to frontend
4. **Prefer conditional compilation** - Use `#[cfg(...)]` over runtime checks in Rust when possible
5. **Keep Linux simple** - Native decorations work best across desktop environments
6. **Document platform assumptions** - Note any platform-specific behavior in comments

## Files Reference

| File                                   | Purpose                   |
| -------------------------------------- | ------------------------- |
| `src/hooks/use-platform.ts`            | Platform detection hooks  |
| `src/components/titlebar/TitleBar.tsx` | Platform-aware title bar  |
| `src-tauri/tauri.*.conf.json`          | Platform-specific configs |
