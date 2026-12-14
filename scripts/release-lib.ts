/**
 * Building blocks of `bun run release vX.Y.Z` (entry: `scripts/release.ts`).
 *
 * Everything here is pure or takes its side effects (git, gh, file
 * access, output) through `ReleaseDeps`, so the whole flow is unit
 * tested without touching the repository. See docs/developer/releases.md.
 */

export const RELEASE_BRANCH = 'main'
export const RELEASE_REMOTE = 'origin'
export const RELEASE_WORKFLOW = 'release.yml'

/** Every file that carries the app version, relative to the repo root. */
export const VERSION_FILES = {
  packageJson: 'package.json',
  tauriConf: 'src-tauri/tauri.conf.json',
  cargoToml: 'src-tauri/Cargo.toml',
  cargoLock: 'src-tauri/Cargo.lock',
} as const

type VersionFileKey = keyof typeof VERSION_FILES
export type VersionFileContents = Record<VersionFileKey, string>

export const USAGE = `Usage: bun run release [--dry-run] vX.Y.Z

Bumps package.json, src-tauri/tauri.conf.json, src-tauri/Cargo.toml and
src-tauri/Cargo.lock to X.Y.Z, commits them as "chore: release vX.Y.Z",
pushes ${RELEASE_BRANCH} and starts .github/workflows/${RELEASE_WORKFLOW}.
When the version is already current, only the workflow is started.

  --dry-run   print the plan and the preflight result, change nothing
  -h, --help  show this help`

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/

export interface ReleaseVersion {
  /** `v`-prefixed tag, e.g. `v1.2.3`. */
  tag: string
  /** Bare version written into the files, e.g. `1.2.3`. */
  version: string
}

/**
 * Normalises a version argument the same way the `resolve-tag` job in
 * release.yml does: surrounding whitespace and trailing dots are
 * stripped and the leading `v` is optional. Returns null when the
 * result is not `X.Y.Z` or `X.Y.Z-prerelease`.
 */
export function normalizeVersion(raw: string): ReleaseVersion | null {
  const version = raw
    .replace(/^\s+/, '')
    .replace(/[\s.]+$/, '')
    .replace(/^[vV]/, '')
  return SEMVER.test(version) ? { tag: `v${version}`, version } : null
}

/**
 * Orders two semver strings (-1, 0, 1). A release sorts after its
 * pre-releases; two pre-releases of the same version compare as plain
 * strings, which is enough to catch an accidental downgrade.
 */
export function compareVersions(a: string, b: string): number {
  const pa = SEMVER.exec(a)
  const pb = SEMVER.exec(b)
  if (pa === null || pb === null) {
    throw new Error(`Cannot compare versions '${a}' and '${b}'`)
  }
  for (let i = 1; i <= 3; i++) {
    const diff = Number(pa[i]) - Number(pb[i])
    if (diff !== 0) return Math.sign(diff)
  }
  const preA = pa[4]
  const preB = pb[4]
  if (preA === preB) return 0
  if (preA === undefined) return 1
  if (preB === undefined) return -1
  return preA < preB ? -1 : 1
}

// ---------------------------------------------------------------------------
// package.json / tauri.conf.json
// ---------------------------------------------------------------------------

/** Top-level `"version"` key of a prettier-formatted (2-space) JSON file. */
const JSON_TOP_LEVEL_VERSION = /^( {2}"version"\s*:\s*)"[^"]*"/m

export function readJsonVersion(text: string, path: string): string {
  const { version } = JSON.parse(text) as { version?: unknown }
  if (typeof version !== 'string') {
    throw new Error(`${path} has no top-level "version" string`)
  }
  return version
}

/** Rewrites only the top-level `"version"` value, keeping all formatting. */
export function setJsonVersion(
  text: string,
  version: string,
  path: string
): string {
  if (!JSON_TOP_LEVEL_VERSION.test(text)) {
    throw new Error(`${path} has no top-level "version" line to update`)
  }
  const updated = text.replace(JSON_TOP_LEVEL_VERSION, `$1"${version}"`)
  if (readJsonVersion(updated, path) !== version) {
    throw new Error(`Updating ${path} did not change its top-level version`)
  }
  return updated
}

// ---------------------------------------------------------------------------
// Cargo.toml — only the [package] table, never a dependency's `version`
// ---------------------------------------------------------------------------

const TOML_TABLE_HEADER = /^\s*\[/
const TOML_PACKAGE_HEADER = /^\s*\[package\]\s*(?:#[^\n]*)?$/

function cargoPackageKey(
  lines: readonly string[],
  key: 'name' | 'version'
): { index: number; prefix: string; value: string } {
  const start = lines.findIndex(line => TOML_PACKAGE_HEADER.test(line))
  if (start === -1) throw new Error('Cargo.toml has no [package] table')
  const keyLine = new RegExp(`^(\\s*${key}\\s*=\\s*)"([^"]*)"`)
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i] as string
    if (TOML_TABLE_HEADER.test(line)) break
    const match = keyLine.exec(line)
    if (match !== null) {
      return { index: i, prefix: match[1] as string, value: match[2] as string }
    }
  }
  throw new Error(`Cargo.toml [package] has no literal ${key} = "..." entry`)
}

export function readCargoPackageField(
  toml: string,
  key: 'name' | 'version'
): string {
  return cargoPackageKey(toml.split('\n'), key).value
}

export function setCargoPackageVersion(toml: string, version: string): string {
  const lines = toml.split('\n')
  const { index, prefix, value } = cargoPackageKey(lines, 'version')
  const line = lines[index] as string
  lines[index] =
    `${prefix}"${version}"` + line.slice(prefix.length + value.length + 2)
  return lines.join('\n')
}

// ---------------------------------------------------------------------------
// Cargo.lock — the local (source-less) [[package]] entry of the crate
// ---------------------------------------------------------------------------

function cargoLockVersionLine(lines: readonly string[], crate: string): number {
  const found: number[] = []
  let name: string | undefined
  let versionLine = -1
  let hasSource = false
  const flush = () => {
    if (name === crate && !hasSource && versionLine !== -1) {
      found.push(versionLine)
    }
    name = undefined
    versionLine = -1
    hasSource = false
  }
  lines.forEach((raw, i) => {
    const line = raw.trimEnd()
    if (line === '[[package]]') {
      flush()
    } else if (line.startsWith('name = "')) {
      name = line.slice('name = "'.length, -1)
    } else if (line.startsWith('version = "')) {
      versionLine = i
    } else if (line.startsWith('source = ')) {
      hasSource = true
    }
  })
  flush()
  if (found.length !== 1) {
    throw new Error(
      `Expected exactly one local "${crate}" package in Cargo.lock, found ${found.length}`
    )
  }
  return found[0] as number
}

const LOCK_VERSION = /^(version = )"([^"]*)"/

export function readCargoLockVersion(lock: string, crate: string): string {
  const lines = lock.split('\n')
  const line = lines[cargoLockVersionLine(lines, crate)] as string
  return (LOCK_VERSION.exec(line) as RegExpExecArray)[2] as string
}

export function setCargoLockVersion(
  lock: string,
  crate: string,
  version: string
): string {
  const lines = lock.split('\n')
  const index = cargoLockVersionLine(lines, crate)
  lines[index] = (lines[index] as string).replace(
    LOCK_VERSION,
    `$1"${version}"`
  )
  return lines.join('\n')
}

// ---------------------------------------------------------------------------
// Plan
// ---------------------------------------------------------------------------

export interface FileChange {
  path: string
  from: string
  to: string
  content: string
}

export interface ReleasePlan extends ReleaseVersion {
  /** Files whose version differs from the target; empty = already current. */
  changes: FileChange[]
}

/**
 * Computes the file rewrites for a release. Refuses a target older than
 * any version currently in the files, so a typo cannot push a downgrade.
 */
export function computePlan(
  target: ReleaseVersion,
  files: VersionFileContents
): ReleasePlan {
  const crate = readCargoPackageField(files.cargoToml, 'name')
  const editors: Record<
    VersionFileKey,
    { read: (text: string) => string; write: (text: string) => string }
  > = {
    packageJson: {
      read: text => readJsonVersion(text, VERSION_FILES.packageJson),
      write: text =>
        setJsonVersion(text, target.version, VERSION_FILES.packageJson),
    },
    tauriConf: {
      read: text => readJsonVersion(text, VERSION_FILES.tauriConf),
      write: text =>
        setJsonVersion(text, target.version, VERSION_FILES.tauriConf),
    },
    cargoToml: {
      read: text => readCargoPackageField(text, 'version'),
      write: text => setCargoPackageVersion(text, target.version),
    },
    cargoLock: {
      read: text => readCargoLockVersion(text, crate),
      write: text => setCargoLockVersion(text, crate, target.version),
    },
  }
  const changes: FileChange[] = []
  for (const key of Object.keys(VERSION_FILES) as VersionFileKey[]) {
    const path = VERSION_FILES[key]
    const text = files[key]
    const from = editors[key].read(text)
    if (from === target.version) continue
    if (compareVersions(target.version, from) < 0) {
      throw new Error(
        `Refusing to downgrade ${path} from ${from} to ${target.version}`
      )
    }
    changes.push({
      path,
      from,
      to: target.version,
      content: editors[key].write(text),
    })
  }
  return { ...target, changes }
}

// ---------------------------------------------------------------------------
// Orchestration (side effects injected)
// ---------------------------------------------------------------------------

export interface CommandResult {
  status: number
  stdout: string
  stderr: string
}

export interface ReleaseDeps {
  /** Runs a command in the repo root. `inherit` streams its output. */
  run: (
    command: string,
    args: readonly string[],
    options?: { inherit?: boolean }
  ) => CommandResult
  readFile: (path: string) => string
  writeFile: (path: string, content: string) => void
  log: (message: string) => void
  error: (message: string) => void
}

export interface ReleaseArgs {
  dryRun: boolean
  help: boolean
  version?: string
}

export function parseArgs(argv: readonly string[]): ReleaseArgs {
  const args: ReleaseArgs = { dryRun: false, help: false }
  for (const arg of argv) {
    if (arg === '--dry-run') args.dryRun = true
    else if (arg === '-h' || arg === '--help') args.help = true
    else if (arg.startsWith('-')) throw new Error(`Unknown option ${arg}`)
    else if (args.version !== undefined) {
      throw new Error(`Unexpected extra argument ${arg}`)
    } else args.version = arg
  }
  if (!args.help && args.version === undefined) {
    throw new Error('Missing version')
  }
  return args
}

/**
 * Read-only checks a release must pass. Untracked files never block;
 * tracked changes, another branch or a main that differs from
 * origin/main (ahead or behind) do, and so does a missing `gh` login.
 */
export function preflight(deps: ReleaseDeps): string[] {
  const problems: string[] = []
  const git = (...args: string[]) => deps.run('git', args)

  const branch = git('rev-parse', '--abbrev-ref', 'HEAD').stdout.trim()
  if (branch !== RELEASE_BRANCH) {
    problems.push(
      `Current branch is '${branch}'; releases are cut from '${RELEASE_BRANCH}'.`
    )
  }

  const dirty = git('status', '--porcelain', '--untracked-files=no').stdout
  if (dirty.trim() !== '') {
    problems.push(
      `Tracked files have uncommitted changes; commit or stash them first:\n${dirty.trimEnd()}`
    )
  }

  const fetch = git('fetch', '--quiet', RELEASE_REMOTE, RELEASE_BRANCH)
  if (fetch.status !== 0) {
    problems.push(
      `Could not fetch ${RELEASE_REMOTE}/${RELEASE_BRANCH}: ${fetch.stderr.trim()}`
    )
  } else {
    const counts = git(
      'rev-list',
      '--left-right',
      '--count',
      `${RELEASE_BRANCH}...${RELEASE_REMOTE}/${RELEASE_BRANCH}`
    ).stdout
    const [ahead, behind] = counts.trim().split(/\s+/)
    if (ahead !== '0' || behind !== '0') {
      problems.push(
        `Local ${RELEASE_BRANCH} is not in sync with ${RELEASE_REMOTE}/${RELEASE_BRANCH} (ahead ${ahead}, behind ${behind}); pull or push first.`
      )
    }
  }

  if (deps.run('gh', ['auth', 'status']).status !== 0) {
    problems.push(
      'The GitHub CLI (gh) is missing or not logged in; run `gh auth login`.'
    )
  }
  return problems
}

function readVersionFiles(deps: ReleaseDeps): VersionFileContents {
  const files = {} as VersionFileContents
  for (const key of Object.keys(VERSION_FILES) as VersionFileKey[]) {
    files[key] = deps.readFile(VERSION_FILES[key])
  }
  return files
}

type Command = [command: string, args: string[]]

/** Shell-style rendering for the plan and recovery hints. */
function formatCommand([command, args]: Command): string {
  return [command, ...args]
    .map(part => (/\s/.test(part) ? `"${part}"` : part))
    .join(' ')
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Runs `bun run release …`; returns the process exit code. */
export function release(argv: readonly string[], deps: ReleaseDeps): number {
  let args: ReleaseArgs
  try {
    args = parseArgs(argv)
  } catch (error) {
    deps.error(`${errorMessage(error)}\n\n${USAGE}`)
    return 2
  }
  if (args.help) {
    deps.log(USAGE)
    return 0
  }
  const target = normalizeVersion(args.version as string)
  if (target === null) {
    deps.error(
      `'${args.version}' is not a valid release version. Use the form v1.2.3 (or 1.2.3).`
    )
    return 2
  }

  let plan: ReleasePlan
  try {
    plan = computePlan(target, readVersionFiles(deps))
  } catch (error) {
    deps.error(errorMessage(error))
    return 1
  }

  const paths = plan.changes.map(change => change.path)
  const bumpSteps: Command[] = [
    ['git', ['add', '--', ...paths]],
    ['git', ['commit', '-m', `chore: release ${plan.tag}`]],
    ['git', ['push', RELEASE_REMOTE, RELEASE_BRANCH]],
  ]
  // Index of the commit step; a failure after it leaves a local commit.
  const commitStep = paths.length > 0 ? 1 : -1
  const steps: Command[] = [
    ...(paths.length > 0 ? bumpSteps : []),
    [
      'gh',
      [
        'workflow',
        'run',
        RELEASE_WORKFLOW,
        '--ref',
        RELEASE_BRANCH,
        '-f',
        `version=${plan.tag}`,
      ],
    ],
  ]

  deps.log(`Release ${plan.tag}${args.dryRun ? ' (dry run)' : ''}`)
  if (paths.length === 0) {
    deps.log(`  Version is already ${plan.version}; no bump commit.`)
  }
  for (const change of plan.changes) {
    deps.log(`  ${change.path}: ${change.from} -> ${change.to}`)
  }
  for (const command of steps) deps.log(`  ${formatCommand(command)}`)

  const problems = preflight(deps)
  if (problems.length > 0) {
    for (const problem of problems) deps.error(`✗ ${problem}`)
    deps.error(
      args.dryRun
        ? 'A real run would refuse to release.'
        : 'Refusing to release.'
    )
    return 1
  }
  if (args.dryRun) {
    deps.log('Preflight passed. Dry run: nothing was changed.')
    return 0
  }

  for (const change of plan.changes) {
    deps.writeFile(change.path, change.content)
  }
  for (const [index, [command, commandArgs]] of steps.entries()) {
    if (deps.run(command, commandArgs, { inherit: true }).status === 0) {
      continue
    }
    deps.error(`'${formatCommand([command, commandArgs])}' failed.`)
    deps.error(
      index <= commitStep
        ? `Nothing was committed. Undo the version bump with\n  git checkout HEAD -- ${paths.join(' ')}\nand run the release again.`
        : `Finish the release by hand:\n  ${steps.slice(index).map(formatCommand).join('\n  ')}`
    )
    return 1
  }

  deps.log(
    `Started ${RELEASE_WORKFLOW} for ${plan.tag}. Follow it with: gh run watch $(gh run list --workflow=${RELEASE_WORKFLOW} --limit 1 --json databaseId --jq '.[0].databaseId')`
  )
  return 0
}
