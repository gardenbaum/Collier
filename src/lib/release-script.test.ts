/**
 * Unit tests for `bun run release vX.Y.Z` (scripts/release-lib.ts).
 * Git, gh and the file system are faked through `ReleaseDeps`, so
 * nothing here touches the repository.
 */

import { describe, it, expect } from 'vitest'
import {
  compareVersions,
  computePlan,
  normalizeVersion,
  parseArgs,
  preflight,
  readCargoLockVersion,
  readCargoPackageField,
  readJsonVersion,
  release,
  setCargoLockVersion,
  setCargoPackageVersion,
  setJsonVersion,
  VERSION_FILES,
  type CommandResult,
  type ReleaseDeps,
  type VersionFileContents,
} from '../../scripts/release-lib'

const CARGO_TOML = `[package]
name = "collier"
version = "0.1.1" # app version
edition = "2021"

[build-dependencies]
tauri-build = { version = "2", features = [] }

[dependencies]
serde = { version = "1", features = ["derive"] }

[dependencies.extra]
version = "9.9.9"
`

const CARGO_LOCK = `version = 4

[[package]]
name = "chrono"
version = "0.4.40"
source = "registry+https://github.com/rust-lang/crates.io-index"

[[package]]
name = "collier"
version = "0.1.1"
dependencies = [
 "chrono",
]

[[package]]
name = "collier"
version = "0.1.1"
source = "registry+https://github.com/rust-lang/crates.io-index"
`

const PACKAGE_JSON = `{
  "name": "collier",
  "private": true,
  "version": "0.1.1",
  "files": ["dist"],
  "devDependencies": {
    "nested": { "version": "5.0.0" }
  }
}
`

const TAURI_CONF = `{
  "$schema": "https://schema.tauri.app/config/2",
  "productName": "Collier",
  "version": "0.1.1",
  "identifier": "com.gardenbaum.collier"
}
`

function files(
  overrides: Partial<VersionFileContents> = {}
): VersionFileContents {
  return {
    packageJson: PACKAGE_JSON,
    tauriConf: TAURI_CONF,
    cargoToml: CARGO_TOML,
    cargoLock: CARGO_LOCK,
    ...overrides,
  }
}

describe('normalizeVersion', () => {
  it.each([
    ['v1.2.3', 'v1.2.3', '1.2.3'],
    ['1.2.3', 'v1.2.3', '1.2.3'],
    [' V1.2.3. ', 'v1.2.3', '1.2.3'],
    ['v1.0.0-rc.1', 'v1.0.0-rc.1', '1.0.0-rc.1'],
  ])('accepts %j as %s', (raw, tag, version) => {
    expect(normalizeVersion(raw)).toEqual({ tag, version })
  })

  it.each(['', 'v1.2', '1.2.3.4', 'vv1.2.3', 'v1.2.3-', 'latest'])(
    'rejects %j',
    raw => {
      expect(normalizeVersion(raw)).toBeNull()
    }
  )
})

describe('compareVersions', () => {
  it.each([
    ['1.2.3', '1.2.3', 0],
    ['1.10.0', '1.9.9', 1],
    ['0.1.1', '0.2.0', -1],
    ['1.0.0', '1.0.0-rc.1', 1],
    ['1.0.0-rc.1', '1.0.0', -1],
    ['1.0.0-rc.1', '1.0.0-rc.2', -1],
    ['1.0.0-rc.2', '1.0.0-rc.1', 1],
  ])('compares %s with %s as %i', (a, b, expected) => {
    expect(compareVersions(a, b)).toBe(expected)
  })

  it('throws on a non-semver value', () => {
    expect(() => compareVersions('1.0', '1.0.0')).toThrow(/Cannot compare/)
  })
})

describe('JSON version edit', () => {
  it('rewrites only the top-level version and keeps formatting', () => {
    const updated = setJsonVersion(PACKAGE_JSON, '0.2.0', 'package.json')
    expect(updated).toBe(
      PACKAGE_JSON.replace('"version": "0.1.1"', '"version": "0.2.0"')
    )
    expect(readJsonVersion(updated, 'package.json')).toBe('0.2.0')
  })

  it('refuses a file without a top-level version line', () => {
    expect(() =>
      setJsonVersion('{\n  "name": "x"\n}\n', '1.0.0', 'x.json')
    ).toThrow(/no top-level "version" line/)
  })

  it('refuses when the matched line is not the top-level key', () => {
    const misindented =
      '{\n"version": "1.0.0",\n"a": {\n  "version": "x"\n}\n}\n'
    expect(() => setJsonVersion(misindented, '2.0.0', 'x.json')).toThrow(
      /did not change its top-level version/
    )
  })

  it('reports a missing version when reading', () => {
    expect(() => readJsonVersion('{"name": "x"}', 'x.json')).toThrow(
      /x.json has no top-level "version" string/
    )
  })
})

describe('Cargo.toml [package] version edit', () => {
  it('reads name and version from [package] only', () => {
    expect(readCargoPackageField(CARGO_TOML, 'name')).toBe('collier')
    expect(readCargoPackageField(CARGO_TOML, 'version')).toBe('0.1.1')
  })

  it('changes the [package] version and nothing else', () => {
    const updated = setCargoPackageVersion(CARGO_TOML, '0.2.0')
    expect(updated).toBe(
      CARGO_TOML.replace(
        'version = "0.1.1" # app version',
        'version = "0.2.0" # app version'
      )
    )
  })

  it('finds [package] when it is not the first table and keeps CRLF', () => {
    const toml =
      '[dependencies]\r\nfoo = "1"\r\nversion = "7.0.0"\r\n\r\n[package] # app\r\nname = "x"\r\nversion = "1.0.0"\r\n'
    expect(setCargoPackageVersion(toml, '1.1.0')).toBe(
      toml.replace('version = "1.0.0"', 'version = "1.1.0"')
    )
  })

  it('refuses a manifest without [package]', () => {
    expect(() => readCargoPackageField('[workspace]\n', 'name')).toThrow(
      /no \[package\] table/
    )
  })

  it('refuses an inherited version instead of editing a later table', () => {
    const toml =
      '[package]\nname = "x"\nversion.workspace = true\n\n[dependencies.y]\nversion = "1"\n'
    expect(() => setCargoPackageVersion(toml, '2.0.0')).toThrow(
      /no literal version = "..." entry/
    )
  })
})

describe('Cargo.lock package version edit', () => {
  it('touches only the local (source-less) crate entry', () => {
    expect(readCargoLockVersion(CARGO_LOCK, 'collier')).toBe('0.1.1')
    const updated = setCargoLockVersion(CARGO_LOCK, 'collier', '0.2.0')
    expect(updated).toBe(
      CARGO_LOCK.replace(
        'name = "collier"\nversion = "0.1.1"\ndependencies',
        'name = "collier"\nversion = "0.2.0"\ndependencies'
      )
    )
  })

  it('refuses when the crate has no local entry', () => {
    expect(() => readCargoLockVersion(CARGO_LOCK, 'missing')).toThrow(
      /exactly one local "missing" package in Cargo.lock, found 0/
    )
  })

  it('ignores an entry without a version line', () => {
    const lock = '[[package]]\nname = "collier"\n'
    expect(() => readCargoLockVersion(lock, 'collier')).toThrow(/found 0/)
  })
})

describe('computePlan', () => {
  const target = { tag: 'v0.2.0', version: '0.2.0' }

  it('bumps all four files', () => {
    const plan = computePlan(target, files())
    expect(plan.tag).toBe('v0.2.0')
    expect(plan.changes.map(c => [c.path, c.from, c.to])).toEqual([
      [VERSION_FILES.packageJson, '0.1.1', '0.2.0'],
      [VERSION_FILES.tauriConf, '0.1.1', '0.2.0'],
      [VERSION_FILES.cargoToml, '0.1.1', '0.2.0'],
      [VERSION_FILES.cargoLock, '0.1.1', '0.2.0'],
    ])
    const lock = plan.changes[3]?.content ?? ''
    expect(readCargoLockVersion(lock, 'collier')).toBe('0.2.0')
  })

  it('is empty when the version is already current', () => {
    const plan = computePlan({ tag: 'v0.1.1', version: '0.1.1' }, files())
    expect(plan.changes).toEqual([])
  })

  it('bumps only the files that drifted', () => {
    const plan = computePlan(
      { tag: 'v0.1.1', version: '0.1.1' },
      files({ cargoLock: CARGO_LOCK.replace('0.1.1"\ndep', '0.1.0"\ndep') })
    )
    expect(plan.changes.map(c => c.path)).toEqual([VERSION_FILES.cargoLock])
  })

  it('refuses a downgrade', () => {
    expect(() =>
      computePlan({ tag: 'v0.1.0', version: '0.1.0' }, files())
    ).toThrow('Refusing to downgrade package.json from 0.1.1 to 0.1.0')
  })
})

describe('parseArgs', () => {
  it('parses version and flags', () => {
    expect(parseArgs(['--dry-run', 'v1.0.0'])).toEqual({
      dryRun: true,
      help: false,
      version: 'v1.0.0',
    })
    expect(parseArgs(['-h']).help).toBe(true)
    expect(parseArgs(['--help']).help).toBe(true)
  })

  it.each([
    [['--force', 'v1.0.0'], /Unknown option --force/],
    [['v1.0.0', 'v2.0.0'], /Unexpected extra argument v2.0.0/],
    [['--dry-run'], /Missing version/],
  ])('rejects %j', (argv, message) => {
    expect(() => parseArgs(argv)).toThrow(message)
  })
})

// ---------------------------------------------------------------------------
// Fake side effects
// ---------------------------------------------------------------------------

interface FakeOptions {
  branch?: string
  dirty?: string
  fetchFails?: boolean
  counts?: string
  ghLoggedIn?: boolean
  failing?: string
  files?: VersionFileContents
}

function fakeDeps(options: FakeOptions = {}) {
  const calls: string[] = []
  const written: Record<string, string> = {}
  const out: string[] = []
  const err: string[] = []
  const contents = options.files ?? files()
  const byPath = Object.fromEntries(
    (Object.keys(VERSION_FILES) as (keyof typeof VERSION_FILES)[]).map(key => [
      VERSION_FILES[key],
      contents[key],
    ])
  )
  const ok = (stdout = ''): CommandResult => ({
    status: 0,
    stdout,
    stderr: '',
  })
  const deps: ReleaseDeps = {
    run: (command, args) => {
      const line = [command, ...args].join(' ')
      calls.push(line)
      if (options.failing !== undefined && line.startsWith(options.failing)) {
        return { status: 1, stdout: '', stderr: 'boom' }
      }
      if (line === 'git rev-parse --abbrev-ref HEAD') {
        return ok(`${options.branch ?? 'main'}\n`)
      }
      if (line.startsWith('git status')) return ok(options.dirty ?? '')
      if (line.startsWith('git fetch') && options.fetchFails === true) {
        return { status: 128, stdout: '', stderr: 'no network\n' }
      }
      if (line.startsWith('git rev-list')) {
        return ok(options.counts ?? '0\t0\n')
      }
      if (line === 'gh auth status' && options.ghLoggedIn === false) {
        return { status: 127, stdout: '', stderr: '' }
      }
      return ok()
    },
    readFile: path => byPath[path] ?? '',
    writeFile: (path, content) => {
      written[path] = content
    },
    log: message => out.push(message),
    error: message => err.push(message),
  }
  const sideEffects = () =>
    calls.filter(
      c =>
        c.startsWith('git add') ||
        c.startsWith('git commit') ||
        c.startsWith('git push') ||
        c.startsWith('gh workflow')
    )
  return { deps, calls, written, out, err, sideEffects }
}

describe('preflight', () => {
  it('passes on a clean, synced main with gh logged in', () => {
    const { deps, calls } = fakeDeps()
    expect(preflight(deps)).toEqual([])
    // Untracked files must not block: only tracked changes are queried.
    expect(calls).toContain('git status --porcelain --untracked-files=no')
    expect(calls).toContain('git fetch --quiet origin main')
  })

  it('reports every problem at once', () => {
    const { deps } = fakeDeps({
      branch: 'feat/x',
      dirty: ' M package.json\n',
      counts: '1\t2\n',
      ghLoggedIn: false,
    })
    const problems = preflight(deps)
    expect(problems).toHaveLength(4)
    expect(problems[0]).toMatch(/Current branch is 'feat\/x'/)
    expect(problems[1]).toMatch(/uncommitted changes[\s\S]*M package.json/)
    expect(problems[2]).toMatch(/ahead 1, behind 2/)
    expect(problems[3]).toMatch(/gh auth login/)
  })

  it('reports a failed fetch instead of comparing stale refs', () => {
    const { deps, calls } = fakeDeps({ fetchFails: true })
    expect(preflight(deps)).toEqual(['Could not fetch origin/main: no network'])
    expect(calls.some(c => c.startsWith('git rev-list'))).toBe(false)
  })
})

describe('release', () => {
  it('bumps, commits only the version files, pushes and dispatches', () => {
    const { deps, written, sideEffects, out } = fakeDeps()
    expect(release(['v0.2.0'], deps)).toBe(0)
    expect(Object.keys(written)).toEqual(Object.values(VERSION_FILES))
    expect(readJsonVersion(written['package.json'] ?? '', 'p')).toBe('0.2.0')
    expect(sideEffects()).toEqual([
      `git add -- ${Object.values(VERSION_FILES).join(' ')}`,
      'git commit -m chore: release v0.2.0',
      'git push origin main',
      'gh workflow run release.yml --ref main -f version=v0.2.0',
    ])
    expect(out.join('\n')).toContain('git commit -m "chore: release v0.2.0"')
  })

  it('only dispatches when the version is already current', () => {
    const { deps, written, sideEffects, out } = fakeDeps()
    expect(release(['0.1.1'], deps)).toBe(0)
    expect(written).toEqual({})
    expect(sideEffects()).toEqual([
      'gh workflow run release.yml --ref main -f version=v0.1.1',
    ])
    expect(out).toContain('  Version is already 0.1.1; no bump commit.')
  })

  it('prints the plan without writing on --dry-run', () => {
    const { deps, written, sideEffects, out } = fakeDeps()
    expect(release(['--dry-run', 'v0.2.0'], deps)).toBe(0)
    expect(written).toEqual({})
    expect(sideEffects()).toEqual([])
    expect(out).toContain('  src-tauri/Cargo.toml: 0.1.1 -> 0.2.0')
    expect(out.at(-1)).toMatch(/Dry run: nothing was changed/)
  })

  it('refuses before writing when preflight fails', () => {
    const { deps, written, sideEffects, err } = fakeDeps({ branch: 'dev' })
    expect(release(['v0.2.0'], deps)).toBe(1)
    expect(written).toEqual({})
    expect(sideEffects()).toEqual([])
    expect(err.at(-1)).toBe('Refusing to release.')
  })

  it('tells a dry run what a real run would refuse', () => {
    const { deps, err } = fakeDeps({ dirty: ' M a\n' })
    expect(release(['--dry-run', 'v0.2.0'], deps)).toBe(1)
    expect(err.at(-1)).toBe('A real run would refuse to release.')
  })

  it('explains how to undo the bump when the commit fails', () => {
    const { deps, sideEffects, err } = fakeDeps({ failing: 'git commit' })
    expect(release(['v0.2.0'], deps)).toBe(1)
    expect(sideEffects()).toHaveLength(2)
    expect(err.join('\n')).toMatch(
      /Nothing was committed[\s\S]*git checkout HEAD -- package.json/
    )
  })

  it('lists the remaining commands when the push fails', () => {
    const { deps, sideEffects, err } = fakeDeps({ failing: 'git push' })
    expect(release(['v0.2.0'], deps)).toBe(1)
    expect(sideEffects()).toHaveLength(3)
    expect(err).toEqual([
      "'git push origin main' failed.",
      'Finish the release by hand:\n  git push origin main\n  gh workflow run release.yml --ref main -f version=v0.2.0',
    ])
  })

  it('reports a failed dispatch', () => {
    const { deps, err } = fakeDeps({ failing: 'gh workflow' })
    expect(release(['v0.1.1'], deps)).toBe(1)
    expect(err.at(-1)).toMatch(/Finish the release by hand/)
  })

  it('rejects invalid input with exit code 2', () => {
    const usage = fakeDeps()
    expect(release([], usage.deps)).toBe(2)
    expect(usage.err[0]).toMatch(/Missing version[\s\S]*Usage:/)

    const invalid = fakeDeps()
    expect(release(['v1.2'], invalid.deps)).toBe(2)
    expect(invalid.err[0]).toMatch(/'v1.2' is not a valid release version/)
    expect(invalid.calls).toEqual([])
  })

  it('prints help', () => {
    const { deps, out } = fakeDeps()
    expect(release(['--help'], deps)).toBe(0)
    expect(out[0]).toMatch(/^Usage: bun run release/)
  })

  it('stops on unreadable version files', () => {
    const { deps, err, calls } = fakeDeps({
      files: files({ cargoToml: '[workspace]\n' }),
    })
    expect(release(['v0.2.0'], deps)).toBe(1)
    expect(err).toEqual(['Cargo.toml has no [package] table'])
    expect(calls).toEqual([])
  })

  it('stringifies non-Error failures', () => {
    const { deps, err } = fakeDeps()
    deps.readFile = () => {
      throw 'disk gone'
    }
    expect(release(['v0.2.0'], deps)).toBe(1)
    expect(err).toEqual(['disk gone'])
  })
})
