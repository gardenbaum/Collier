/**
 * CycloneDX SBOM of the frontend dependencies that ship in Collier
 * (used by `scripts/release-check.ts sbom-js`).
 *
 * The Rust side comes from `cargo cyclonedx`; for JavaScript no CycloneDX
 * generator reads `bun.lock`, so this walks the lockfile itself: starting
 * at the `dependencies` of package.json (devDependencies are build tools
 * and never reach the bundle), it follows each package's dependencies,
 * optional dependencies and required peers with bun's nested-key lookup
 * (`parent/child` before the hoisted `child`).
 */

import { randomUUID } from 'node:crypto'

interface LockMeta {
  dependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  optionalPeers?: string[]
}

type LockEntry = [string, ...unknown[]]

interface BunLock {
  workspaces?: Record<
    string,
    { name?: string; dependencies?: Record<string, string> }
  >
  packages?: Record<string, LockEntry>
}

/** Parses bun.lock (JSON with trailing commas) without a JSONC dependency. */
export function parseBunLock(text: string): BunLock {
  let out = ''
  let inString = false
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i] ?? ''
    if (inString) {
      out += char
      if (char === '\\') {
        out += text[i + 1] ?? ''
        i += 1
      } else if (char === '"') {
        inString = false
      }
      continue
    }
    if (char === '"') {
      inString = true
    } else if (char === ',') {
      // Drop a comma that only precedes whitespace and a closing bracket.
      let j = i + 1
      while (j < text.length && /\s/.test(text[j] ?? '')) j += 1
      if (text[j] === '}' || text[j] === ']') continue
    }
    out += char
  }
  return JSON.parse(out) as BunLock
}

/** `@scope/a/b` → `['@scope/a', 'b']`. */
function splitKey(key: string): string[] {
  const parts = key.split('/')
  const names: string[] = []
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i] ?? ''
    if (part.startsWith('@') && i + 1 < parts.length) {
      names.push(`${part}/${parts[i + 1] ?? ''}`)
      i += 1
    } else {
      names.push(part)
    }
  }
  return names
}

function resolveKey(
  packages: Record<string, LockEntry>,
  parentKey: string,
  dependency: string
): string | undefined {
  const parents = splitKey(parentKey)
  for (let length = parents.length; length >= 0; length -= 1) {
    const candidate = [...parents.slice(0, length), dependency].join('/')
    if (packages[candidate]) return candidate
  }
  return undefined
}

/** `@scope/name@1.2.3` → `['@scope/name', '1.2.3']`. */
export function splitIdent(ident: string): [string, string] {
  const at = ident.lastIndexOf('@')
  if (at <= 0) return [ident, '']
  return [ident.slice(0, at), ident.slice(at + 1)]
}

export function npmPurl(name: string, version: string): string {
  const encoded = name.startsWith('@') ? `%40${name.slice(1)}` : name
  return `pkg:npm/${encoded}@${encodeURIComponent(version)}`
}

function integrityHash(integrity: unknown) {
  if (typeof integrity !== 'string') return []
  const match = /^sha(512|384|256|1)-(.+)$/.exec(integrity)
  if (!match?.[1] || !match[2]) return []
  const alg = match[1] === '1' ? 'SHA-1' : `SHA-${match[1]}`
  return [{ alg, content: Buffer.from(match[2], 'base64').toString('hex') }]
}

export interface ShippedPackage {
  key: string
  name: string
  version: string
  integrity?: string
  dependsOn: string[]
}

/** Every package reachable from the production dependencies, sorted. */
export function shippedPackages(lock: BunLock): ShippedPackage[] {
  const packages = lock.packages ?? {}
  const root = lock.workspaces?.['']?.dependencies ?? {}
  const seen = new Map<string, ShippedPackage>()
  const queue: string[] = []
  const enqueue = (key: string | undefined) => {
    if (key && !seen.has(key)) {
      const entry = packages[key]
      if (!entry) return
      const [name, version] = splitIdent(entry[0])
      const integrity = entry.find(
        (value, i) =>
          i > 0 && typeof value === 'string' && /^sha\d+-/.test(value)
      ) as string | undefined
      seen.set(key, { key, name, version, integrity, dependsOn: [] })
      queue.push(key)
    }
  }
  for (const name of Object.keys(root)) enqueue(resolveKey(packages, '', name))
  while (queue.length > 0) {
    const key = queue.shift() ?? ''
    const entry = packages[key]
    const pkg = seen.get(key)
    if (!entry || !pkg) continue
    const meta = (entry.find(
      (value, i) => i > 0 && typeof value === 'object' && value !== null
    ) ?? {}) as LockMeta
    const optionalPeers = new Set(meta.optionalPeers ?? [])
    const names = [
      ...Object.keys(meta.dependencies ?? {}),
      ...Object.keys(meta.optionalDependencies ?? {}),
      ...Object.keys(meta.peerDependencies ?? {}).filter(
        n => !optionalPeers.has(n)
      ),
    ]
    for (const name of names) {
      const child = resolveKey(packages, key, name)
      if (!child) continue
      enqueue(child)
      if (!pkg.dependsOn.includes(child)) pkg.dependsOn.push(child)
    }
  }
  return [...seen.values()].sort((a, b) => a.key.localeCompare(b.key))
}

export interface SbomOptions {
  appName: string
  appVersion: string
  /** ISO timestamp; injectable for tests. */
  timestamp?: string
  serial?: string
}

/** CycloneDX 1.6 JSON for the shipped frontend packages. */
export function buildJsSbom(lockText: string, options: SbomOptions) {
  const lock = parseBunLock(lockText)
  const shipped = shippedPackages(lock)
  const refOf = new Map(
    shipped.map(pkg => [pkg.key, npmPurl(pkg.name, pkg.version)])
  )
  const appRef = `collier-frontend@${options.appVersion}`
  const rootDeps = Object.keys(lock.workspaces?.['']?.dependencies ?? {})
    .map(name => refOf.get(resolveKey(lock.packages ?? {}, '', name) ?? ''))
    .filter((ref): ref is string => Boolean(ref))
  // Nested copies of the same name@version collapse into one component.
  const byRef = new Map<
    string,
    {
      ref: string
      name: string
      version: string
      integrity?: string
      dependsOn: Set<string>
    }
  >()
  for (const pkg of shipped) {
    const ref = refOf.get(pkg.key) ?? ''
    const component = byRef.get(ref) ?? {
      ref,
      name: pkg.name,
      version: pkg.version,
      integrity: pkg.integrity,
      dependsOn: new Set<string>(),
    }
    for (const key of pkg.dependsOn) {
      const child = refOf.get(key)
      if (child && child !== ref) component.dependsOn.add(child)
    }
    byRef.set(ref, component)
  }
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.6',
    serialNumber: `urn:uuid:${options.serial ?? randomUUID()}`,
    version: 1,
    metadata: {
      timestamp: options.timestamp ?? new Date().toISOString(),
      tools: {
        components: [{ type: 'application', name: 'collier-release-check' }],
      },
      component: {
        type: 'application',
        'bom-ref': appRef,
        name: `${options.appName} frontend`,
        version: options.appVersion,
      },
    },
    components: [...byRef.values()].map(pkg => ({
      type: 'library',
      'bom-ref': pkg.ref,
      name: pkg.name,
      version: pkg.version,
      purl: pkg.ref,
      hashes: integrityHash(pkg.integrity),
    })),
    dependencies: [
      { ref: appRef, dependsOn: [...new Set(rootDeps)] },
      ...[...byRef.values()].map(pkg => ({
        ref: pkg.ref,
        dependsOn: [...pkg.dependsOn].sort(),
      })),
    ],
  }
}
