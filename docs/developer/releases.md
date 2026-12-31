# Releases

Release process, version management, and auto-update system.

## Overview

The release system provides:

- A tagged-release pipeline that builds cross-platform bundles
  (macOS `.dmg` + `.app`, Windows `.msi`, Linux `.AppImage`)
  with cryptographic signing.
- A reusable GitHub Actions E2E harness shared between CI and
  the release gate.
- A one-step release command (`bun run release vX.Y.Z`) that bumps
  `package.json`, `tauri.conf.json`, `Cargo.toml` and `Cargo.lock` in
  lockstep, commits, pushes and starts the release workflow.
- An auto-updater that checks GitHub Releases on launch and
  prompts the user to install signed updates.

The contract for each piece is pinned by tests; see
`src/lib/release-pipeline.test.ts` (vitest unit) and
`tests/e2e/m6-release-hardening.spec.ts` (Xvfb E2E).

## Pipeline

The release workflow (`.github/workflows/release.yml`) is gated
on two jobs, in this order:

1. **`check-all`** — runs `bun run check:all` on `ubuntu-latest`
   (typecheck, lint, ast-grep, prettier, rustfmt, clippy
   `-D warnings`, vitest, `cargo test`).
2. **`e2e`** — `uses: ./.github/workflows/e2e.yml`, the
   reusable xvfb + tauri-driver harness shared with ci.yml.
   Builds the debug binary with `VITE_E2E=1`, seeds the Beads
   fixture, launches the app under tauri-driver, and runs the
   WebdriverIO spec suite.

Before both gates, **`resolve-tag`** normalises the version (tag name,
or the `version` input of a manual run): surrounding whitespace and
trailing dots are stripped and the leading `v` is optional, so
`0.1.0` and `v0.1.0.` both become `v0.1.0`. The result must be semver
and equal `v` + the version in `tauri.conf.json`, `package.json` and
`Cargo.toml`; otherwise the run fails within seconds with a clear
error. All later jobs use the normalised tag.

After both gates are green:

3. **`create-release`** creates a draft GitHub Release for the tag
   (with GitHub-generated release notes and install instructions), or
   reuses an existing draft when a failed run is re-tried. A tag that
   already has a published release is rejected.
4. **`publish-tauri`** builds a 3-entry matrix via
   `tauri-apps/tauri-action` and uploads into that draft:
   macOS arm64 (`macos-latest`, `.dmg` + `.app`; no Intel build),
   Windows x64 (`windows-latest`, `.msi` + NSIS `-setup.exe`) and
   Linux x64 (`ubuntu-22.04`, `.AppImage` + `.deb`).
5. **`publish-release`** flips the draft to published (and marks it
   latest) only after every platform succeeded.

A failing gate halts the entire release; the matrix's own
`fail-fast: false` is so a single platform's failure does not
hide the others in the CI log. A failed platform leaves the draft
unpublished; re-run the failed jobs and the draft is reused.

If no updater signing key secret exists, the build disables
`createUpdaterArtifacts` and ships installers without `latest.json` /
`.sig` (a workflow warning says so). Auto-update then does not work
for that release.

Code signing: macOS bundles are ad-hoc signed (`signingIdentity: "-"`)
and Windows installers are unsigned, so Gatekeeper / SmartScreen warn
on first launch. The release notes tell users how to get past that.

## Required GitHub Secrets

Configure these under **Settings → Secrets and variables →
Actions** before the first tagged release. The release workflow
maps them as follows:

| Secret name                          | Purpose                                                | Source                                                       |
| ------------------------------------ | ------------------------------------------------------ | ------------------------------------------------------------ |
| `TAURI_PRIVATE_KEY`                  | Ed25519 private key used to sign release artifacts     | Contents of the file written by `tauri signer generate`      |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Password that protects the private key (empty if none) | Whatever you passed to `tauri signer generate -p <password>` |

These are mapped to the env-var names `tauri-action`
consumes (`TAURI_SIGNING_PRIVATE_KEY` and
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`) inside the `Build and
release` step. `release.yml` and the manual `build.yml` both accept
the key under either secret name (`TAURI_SIGNING_PRIVATE_KEY` wins
when both exist). The per-push bundles in `ci.yml` are unsigned and
skip updater artefacts, so they need no secret at all. **Never commit
the value of `TAURI_PRIVATE_KEY` to the repo or paste it into a chat /
issue tracker.**

`GITHUB_TOKEN` is provisioned automatically by GitHub Actions
for every workflow run; no setup is required for it.

## Initial Setup

### 1. Generate signing keys

```bash
bun install -g @tauri-apps/cli
tauri signer generate -w ~/.tauri/collier.key
# Enter a password when prompted (or leave empty for none)
# Outputs:
#   - private key  -> ~/.tauri/collier.key     (NEVER commit)
#   - public key   -> printed to stdout        (goes into tauri.conf.json)
```

### 2. Add the GitHub secret

In Settings → Secrets and variables → Actions:

- **Name:** `TAURI_PRIVATE_KEY`
- **Value:** the _entire contents_ of `~/.tauri/collier.key`
  (the `-----BEGIN PRIVATE KEY-----` envelope is part of the
  payload — paste the full file).

Repeat for `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` with the
password you used in step 1 (or an empty value).

### 3. Embed the matching public key

The `tauri.conf.json::plugins.updater.pubkey` value MUST be the
public-key half of the `TAURI_PRIVATE_KEY` you uploaded. If the
two do not match, every existing user gets an "Invalid
signature" error on the next update check and the auto-updater
is effectively bricked until a fixed release ships.

`tauri signer generate` writes the public key to
`~/.tauri/collier.key.pub`; its content (one base64 line) is the
`pubkey` value. To check a key against the embedded pubkey, or to get
the pubkey of an existing key, run:

```bash
TAURI_SIGNING_PRIVATE_KEY="$(cat ~/.tauri/collier.key)" \
TAURI_SIGNING_PRIVATE_KEY_PASSWORD='<password>' \
  bun scripts/release-check.ts signing-key
```

It passes when the key matches; otherwise it prints the pubkey that
belongs to the key. The release workflow runs the same check with the
secrets (job `signing-key`), and a dry run (below) does it without
building anything.

### 4. Pin the updater endpoint

The `plugins.updater.endpoints` array must point at the GitHub
Releases `latest.json` for _this_ repo. A wrong endpoint (e.g.
a fork's `latest.json`) silently misroutes updates.

```jsonc
"plugins": {
  "updater": {
    "active": true,
    "endpoints": [
      "https://github.com/<OWNER>/<REPO>/releases/latest/download/latest.json"
    ],
    "dialog": true,
    "pubkey": "<public key from step 1>"
  }
}
```

The release-hardening E2E spec asserts this endpoint is the
one bundled into the running app's `tauri.conf.json` (via
`commands.getAppMetadata()`'s `updaterEndpoint`).

## Release safeguards

Besides `check-all` and `e2e`, the release workflow checks what the
user actually receives. Builds start only when the first two pass; the
draft is published only when the rest pass.

| Job             | When          | Checks                                                                                                                                                                                                                                                           |
| --------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `signing-key`   | before builds | The signing key secret derives to `plugins.updater.pubkey`. Warns when the pubkey differs from the last published release, because installed copies of that release cannot auto-update across a key rotation.                                                    |
| `audit`         | before builds | `.github/workflows/audit.yml`: `bun audit --production --audit-level=high` and `cargo audit` with `src-tauri/.cargo/audit.toml`. Also weekly and on PRs that change a lockfile.                                                                                  |
| `smoke-linux`   | after builds  | On ubuntu-22.04 and 24.04: `apt-get install` of the deb (declared dependencies must resolve), start under Xvfb, a window titled "Collier" within 60 s that stays 10 s, `apt-get remove`; the same for the AppImage.                                              |
| `smoke-windows` | after builds  | Silent NSIS (`/S`) and MSI (`/qn`) install, start with the same window check, silent uninstall.                                                                                                                                                                  |
| `updater`       | after builds  | `latest.json` of the draft has every platform and the release version, and each bundle downloads (as the updater does, `Accept: application/octet-stream`) and verifies against the embedded pubkey. Skipped (with a warning) when no signing key secret exists. |
| `sbom`          | after builds  | CycloneDX 1.6 SBOMs `Collier_X.Y.Z_sbom-rust.cdx.json` (`cargo cyclonedx`, all targets, no build deps) and `Collier_X.Y.Z_sbom-frontend.cdx.json` (shipped packages from `bun.lock`), attached to the release.                                                   |

Smoke-test logs and screenshots are uploaded as `smoke-*` artifacts.
The check logic lives in `scripts/release-check.ts`
(`scripts/updater-signing.ts`, `scripts/sbom-lib.ts`, tested in
`src/lib/release-checks.test.ts`) and `scripts/release-smoke/`.

### Dry run

```bash
gh workflow run release.yml --ref main -f version=v0.2.0 -f dry_run=true
```

A dry run needs the version that is currently in the four version files
and an already published release of it. It runs `signing-key` and
`audit`, skips `check-all`, `e2e` and the builds, and runs the smoke
tests, the updater check and the SBOM against the published release.
It never changes a release. Use it after touching the release jobs or
the signing secrets.

## Release Process

One command, run on an up-to-date `main`:

```bash
bun run release --dry-run v1.0.0   # optional: show the plan, change nothing
bun run release v1.0.0
```

`scripts/release.ts` (logic in `scripts/release-lib.ts`) is
non-interactive and:

1. Validates the version the same way `resolve-tag` does (leading `v`
   optional, `X.Y.Z` or `X.Y.Z-prerelease`) and refuses a version older
   than the current one.
2. Refuses unless you are on `main`, tracked files have no uncommitted
   changes (untracked files are ignored), `main` equals `origin/main`
   after a fetch, and `gh` is logged in. It reports every problem at
   once.
3. Sets the version in `package.json`, `src-tauri/tauri.conf.json`, the
   `[package]` table of `src-tauri/Cargo.toml` and the app crate's entry
   in `src-tauri/Cargo.lock`. Only those lines change; no Rust toolchain
   is needed.
4. Commits exactly those files as `chore: release v1.0.0` and pushes
   `main`. If every file already carries the version (for example after
   a failed run), there is no commit and nothing to push.
5. Starts the workflow with
   `gh workflow run release.yml --ref main -f version=v1.0.0`.

The workflow runs the two gates, creates the `v1.0.0` tag on the
release commit, builds all platforms into a draft GitHub Release and
publishes it automatically once every platform succeeded. Follow it
with `gh run watch`.

If a step fails, the command says how to recover: before the commit,
`git checkout HEAD -- <files>` undoes the bump; after it, the
remaining `git push` / `gh workflow run` commands are printed. A
failed workflow run is retried with GitHub's _Re-run failed jobs_ (the
draft release is reused) or by running `bun run release v1.0.0` again,
which then only starts the workflow.

The script does not run `bun run check:all`; the `check-all` and `e2e`
jobs of the workflow are the gate.

### Without the command

Pushing a `v*` tag or starting the workflow from the Actions tab also
works, but only when all four files already carry that version; the
`resolve-tag` guard rejects anything else.

## Version Strategy

Semantic versioning (`v1.0.0`):

- **Major** (1.x.x): Breaking changes
- **Minor** (x.1.x): New features, backwards compatible
- **Patch** (x.x.1): Bug fixes

All four files must carry the same version. `bun run release` writes
them together, the vitest guard (`src/lib/release-pipeline.test.ts`)
fails CI on drift, and `resolve-tag` in release.yml refuses a release
whose tag differs from the app version:

- `package.json` → `"version": "1.0.0"`
- `src-tauri/Cargo.toml` → `version = "1.0.0"` in `[package]`
- `src-tauri/Cargo.lock` → `version = "1.0.0"` of the `collier` package
- `src-tauri/tauri.conf.json` → `"version": "1.0.0"`

## Auto-Update System

### Behaviour

- Checks for updates 5 seconds after app launch (driven by
  `App.tsx`'s `runUpdateCheck`, scheduled once on mount).
- Shows the system confirmation dialog when an update is
  available (the updater plugin's `dialog: true` setting in
  `tauri.conf.json`).
- Downloads and installs in the background; prompts for a
  relaunch after install.
- Fails silently on network issues — a missed check is not a
  crash.

### Update Flow

```
App Launch → (5s delay) → Check GitHub → Show Dialog → Download → Install → Restart
```

### Manual Update Check

Users can manually trigger a check via:

- **Menu**: App → Check for Updates
- **Command Palette**: Cmd+K → "Check for Updates"

Both paths invoke the same `runUpdateCheck` helper in
`App.tsx`.

### Verification surface for tests

`commands.getAppMetadata()` (see
`src-tauri/src/commands/app_metadata.rs` and the
auto-generated `src/lib/bindings.ts`) surfaces the bundled
config to the renderer. Under the `VITE_E2E=1` build flag, the
result is exposed on `globalThis.__collierAppMetadata__` for
the E2E suite:

- `name` — `productName` from `tauri.conf.json`
- `version` — semver from `tauri.conf.json`
- `identifier` — reverse-DNS bundle id
- `updaterEndpoint` — first entry of `plugins.updater.endpoints`
- `updaterActive` — `plugins.updater.active`
- `pubkeyFingerprint` — first 16 hex chars of SHA-256 of the
  configured pubkey (stable across runs, never exposes the
  raw signing material)

The release-hardening E2E spec uses this surface to assert
the bundled config matches the release expectations, so a
mistakenly-pointed endpoint or a stripped pubkey fails CI
before any tag is cut.

## Release Artifacts

Each release produces:

- **macOS**: `.dmg` installer + `.app.tar.gz` for Apple Silicon (arm64)
  only; Intel Macs are not supported
- **Windows**: NSIS `-setup.exe` and `.msi` installers (x64)
- **Linux**: `.AppImage` (single-file, runs without install) and `.deb` (x64)
- **Auto-updater**: `latest.json` manifest + `.sig` signature
  per platform bundle (only when the signing key secret exists;
  `latest.json` prefers the NSIS installer on Windows)

For `.rpm`, add the bundle name to the `args:` line of the
`Linux x64` matrix entry in `.github/workflows/release.yml`.

## Security

- Updates are signed with Ed25519; `tauri-action` produces
  the `.sig` sidecar next to each installer, and the bundled
  pubkey in `tauri.conf.json` is used at update-check time to
  reject any tampered payload.
- The `secrets.TAURI_PRIVATE_KEY` value never leaves GitHub
  Actions. The matching pubkey is committed to the repo —
  the private key stays in GitHub's secret store.
- The `pubkeyFingerprint` exposed via `getAppMetadata()` is
  the only signing-key surface the renderer ever sees; the
  raw key bytes never reach the webview.
- `SECURITY.md` covers vulnerability reporting, not signing
  key rotation. To rotate: regenerate the key, upload the new
  private key to GitHub Secrets, replace `pubkey` in
  `tauri.conf.json`, ship a release. Installed copies still
  embed the old pubkey and reject that release, so their users
  must install it by hand once; `signing-key` warns about this.
- v0.1.0 to v0.2.0 embedded pubkey `04837D3BFC71259E` but were
  signed with key `41D48FA555EDEC5C`, so their auto-update never
  worked. v0.3.0 switched the pubkey to the signing key; users of
  earlier versions install v0.3.0 by hand once.

## Troubleshooting

| Issue                         | Solution                                                                                                                    |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Workflow doesn't trigger      | Check `gh auth status`; `bun run release` starts it via `gh workflow run`                                                   |
| `bun run release` refuses     | Fix every listed problem (branch, tracked changes, sync with `origin/main`, `gh` login) and run it again                    |
| `check:all` gate fails        | Run `bun run check:all` locally and fix the reported file                                                                   |
| `e2e` gate times out          | The xvfb harness takes 5-10 min cold; check the `e2e-diagnostics` artifact (app log + `tauri-driver.log`)                   |
| `Invalid signature` on update | `TAURI_PRIVATE_KEY` and `tauri.conf.json::pubkey` are out of sync — run a dry run; `signing-key` prints the matching pubkey |
| Updates not detected          | Verify `plugins.updater.endpoints` points at the right GitHub repo's `latest.json`                                          |
