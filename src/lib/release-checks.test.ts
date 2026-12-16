/**
 * Unit tests for the release safeguards in scripts/updater-signing.ts and
 * scripts/sbom-lib.ts (driven by scripts/release-check.ts in release.yml).
 *
 * The key pair below is a throwaway generated only for these tests with
 * `tauri signer generate -p collier-test`; it signs nothing real.
 */

import { describe, it, expect } from 'vitest'
import { generateKeyPairSync, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  checkUpdaterManifest,
  derivePublicKey,
  formatKeyId,
  parsePublicKey,
  parseSignature,
  scryptParams,
  trustedCommentFields,
  verifySignature,
} from '../../scripts/updater-signing'
import {
  buildJsSbom,
  npmPurl,
  parseBunLock,
  shippedPackages,
  splitIdent,
} from '../../scripts/sbom-lib'

const TEST_SECRET_KEY =
  'dW50cnVzdGVkIGNvbW1lbnQ6IHJzaWduIGVuY3J5cHRlZCBzZWNyZXQga2V5ClJXUlRZMEl5d1dpbk8vM1RqM1VxOUZlSjNmZGVpZ29OUTBmNHlMN01teDVnTEoxTUZSWUFBQkFBQUFBQUFBQUFBQUlBQUFBQU1NRlZwL2UyMkhUTHJ4MGNrS0NSbGFsT0dHRGV1bEVGazJHSEYvdlpMUi80R2FFVDJyTi9PeDdOOGdIays0aFdXYStzNXE2cTdyR0ZNUFYySW1VS2s2V2xGSlFHTDhKQ213RDVNU1I1UFJQY3RtbHprUGJKNW1taXk4NUFPUmVKdmZBV3dmZ21UR1U9Cg=='
const TEST_PASSWORD = 'collier-test'
const TEST_PUBLIC_KEY =
  'dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDNBQjQ2QUE2MTExMzQ0NEMKUldSTVJCTVJwbXEwT2x1YitPV1U0Um5wQUxpS2pDakpPQWJDQ3pZMVlZVmpGNjJyZ2t3ZHkwNWIK'
const BUNDLE = Buffer.from('collier update bundle\n', 'utf8')
/** `tauri signer sign` output for BUNDLE (trusted comment without version). */
const BUNDLE_SIGNATURE =
  'dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVSTVJCTVJwbXEwT3FmY0FzWU1LOHlPeXdHeHlLa0NZeVZyWld6cncrL2VBZ0hMa1B3WWJUdGVGRmVkUWRlYnEzeUM1Skw0bk5BdUVJVUkxVndiZTFFckZZUWtPNW16T2djPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk3NDMzODc2CWZpbGU6YnVuZGxlLmJpbgpROVFqVjNVcmFmeHlhSVpDeUk3RThsQUIwL3FLNm1Sc1NESU96VWsrU2Q1WUxMUmp6NW00VE5aNXM0Q0h2S2lGdFRaYTZ0dVdmKzlHaVpwcGJoelhDUT09Cg=='

function editSignature(edit: (lines: string[]) => void): string {
  const lines = Buffer.from(BUNDLE_SIGNATURE, 'base64')
    .toString('utf8')
    .split('\n')
  edit(lines)
  return Buffer.from(lines.join('\n'), 'utf8').toString('base64')
}

describe('minisign keys', () => {
  it('parses the public key and prints the key id like minisign', () => {
    const key = parsePublicKey(TEST_PUBLIC_KEY)
    expect(formatKeyId(key.keyId)).toBe('3AB46AA61113444C')
    expect(key.key).toHaveLength(32)
  })

  it('derives the public key from the encrypted signing key', () => {
    expect(derivePublicKey(TEST_SECRET_KEY, TEST_PASSWORD)).toBe(
      TEST_PUBLIC_KEY
    )
  })

  it('derives a different key with a wrong password', () => {
    const derived = parsePublicKey(derivePublicKey(TEST_SECRET_KEY, 'wrong'))
    expect(derived.key.equals(parsePublicKey(TEST_PUBLIC_KEY).key)).toBe(false)
  })

  it('rejects input that is not a minisign file', () => {
    expect(() =>
      parsePublicKey(Buffer.from('hello').toString('base64'))
    ).toThrow(/not a base64-encoded minisign file/)
    expect(() => derivePublicKey(TEST_PUBLIC_KEY, '')).toThrow(
      /unexpected length/
    )
  })

  it('picks the scrypt parameters libsodium uses for rsign keys', () => {
    expect(scryptParams(1048576, 33554432)).toEqual({ N: 32768, r: 8, p: 1 })
    expect(scryptParams(1000, 1 << 30)).toEqual({ N: 1024, r: 8, p: 1 })
  })
})

describe('signature verification', () => {
  const publicKey = parsePublicKey(TEST_PUBLIC_KEY)

  it('accepts the bundle tauri signed', () => {
    const signature = parseSignature(BUNDLE_SIGNATURE)
    expect(signature.algorithm).toBe('ED')
    expect(trustedCommentFields(signature.trustedComment).file).toBe(
      'bundle.bin'
    )
    expect(verifySignature(publicKey, signature, BUNDLE)).toBeNull()
  })

  it('rejects a modified bundle', () => {
    const signature = parseSignature(BUNDLE_SIGNATURE)
    expect(
      verifySignature(publicKey, signature, Buffer.from('tampered'))
    ).toMatch(/does not match the file/)
  })

  it('rejects a modified trusted comment', () => {
    const forged = editSignature(lines => {
      lines[2] =
        'trusted comment: timestamp:1797433876\tfile:bundle.bin\tversion:9.9.9'
    })
    expect(verifySignature(publicKey, parseSignature(forged), BUNDLE)).toMatch(
      /trusted comment signature/
    )
  })

  it('names both key ids when another key signed', () => {
    const other = parsePublicKey(derivePublicKey(TEST_SECRET_KEY, 'wrong'))
    expect(
      verifySignature(other, parseSignature(BUNDLE_SIGNATURE), BUNDLE)
    ).toMatch(/signed with key 3AB46AA61113444C, expected [0-9A-F]{16}/)
  })
})

describe('checkUpdaterManifest', () => {
  const publicKey = parsePublicKey(TEST_PUBLIC_KEY)
  const entry = {
    url: 'https://example.test/bundle',
    signature: BUNDLE_SIGNATURE,
  }

  it('passes a complete manifest and downloads each URL once', async () => {
    const urls: string[] = []
    const result = await checkUpdaterManifest({
      manifest: {
        version: '1.0.0',
        platforms: { a: entry, 'a-deb': entry, b: entry },
      },
      version: '1.0.0',
      publicKey,
      requiredPlatforms: ['a', 'b'],
      download: async url => {
        urls.push(url)
        return BUNDLE
      },
    })
    expect(result.problems).toEqual([])
    expect(result.verified).toHaveLength(3)
    expect(urls).toEqual(['https://example.test/bundle'])
  })

  it('reports every problem at once', async () => {
    const result = await checkUpdaterManifest({
      manifest: {
        version: '0.9.0',
        platforms: {
          broken: { url: 'https://example.test/broken', signature: 'bm9wZQ==' },
          offline: {
            url: 'https://example.test/offline',
            signature: BUNDLE_SIGNATURE,
          },
          nourl: { signature: BUNDLE_SIGNATURE },
        },
      },
      version: '1.0.0',
      publicKey,
      requiredPlatforms: ['linux-x86_64'],
      download: async () => {
        throw new Error('HTTP 404')
      },
    })
    expect(result.problems).toEqual([
      'latest.json has version 0.9.0, expected 1.0.0',
      'latest.json lacks platform linux-x86_64',
      'broken: Signature is not a base64-encoded minisign file',
      'offline: download failed (HTTP 404)',
      'nourl: url or signature missing',
    ])
  })

  it('flags a signature made for another version', async () => {
    const result = await checkUpdaterManifest({
      manifest: { version: '1.0.0', platforms: { a: entry } },
      version: '1.0.0',
      publicKey,
      requiredPlatforms: [],
      download: async () => BUNDLE,
    })
    expect(result.problems).toEqual([])
    const stale = editSignature(lines => {
      lines[2] = 'trusted comment: timestamp:1\tfile:bundle.bin\tversion:0.9.0'
    })
    const staleResult = await checkUpdaterManifest({
      manifest: {
        version: '1.0.0',
        platforms: { a: { ...entry, signature: stale } },
      },
      version: '1.0.0',
      publicKey,
      requiredPlatforms: [],
      download: async () => BUNDLE,
    })
    expect(staleResult.problems[0]).toBe('a: signature is for version 0.9.0')
  })
})

const LOCK = `{
  "lockfileVersion": 1,
  "workspaces": {
    "": {
      "name": "app",
      "dependencies": { "a": "^1.0.0", "@s/b": "^2.0.0", },
      "devDependencies": { "dev-only": "^1.0.0", },
    },
  },
  "packages": {
    "a": ["a@1.0.0", "", { "dependencies": { "c": "^1.0.0" } }, "sha512-AAAA"],
    "@s/b": ["@s/b@2.0.0", "", { "dependencies": { "c": "^2.0.0" }, "peerDependencies": { "a": "*", "opt": "*" }, "optionalPeers": ["opt"] }, "sha1-AQID"],
    "@s/b/c": ["c@2.0.0", "", {}, "sha512-BBBB"],
    "c": ["c@1.0.0", "", { "optionalDependencies": { "d": "1" } }, "sha512-CCCC"],
    "d": ["d@1.0.0", "", {}, "sha512-DDDD"],
    "dev-only": ["dev-only@1.0.0", "", {}, "sha512-EEEE"],
    "opt": ["opt@1.0.0", "", {}, "sha512-FFFF"],
    "str": ["str@1.0.0", "", { "x": "a,}" }, "sha512-GGGG"],
  }
}`

describe('frontend SBOM', () => {
  it('parses bun.lock with trailing commas, leaving strings intact', () => {
    const lock = parseBunLock(LOCK)
    expect(lock.packages?.str?.[2]).toEqual({ x: 'a,}' })
  })

  it('follows production dependencies with nested lookup only', () => {
    const keys = shippedPackages(parseBunLock(LOCK)).map(pkg => pkg.key)
    expect(keys).toEqual(['@s/b', '@s/b/c', 'a', 'c', 'd'])
  })

  it('splits idents and builds npm purls', () => {
    expect(splitIdent('@s/b@2.0.0')).toEqual(['@s/b', '2.0.0'])
    expect(npmPurl('@s/b', '2.0.0')).toBe('pkg:npm/%40s/b@2.0.0')
  })

  it('writes CycloneDX components, hashes and the dependency graph', () => {
    const sbom = buildJsSbom(LOCK, {
      appName: 'App',
      appVersion: '1.2.3',
      timestamp: '2026-01-01T00:00:00.000Z',
      serial: '00000000-0000-4000-8000-000000000000',
    })
    expect(sbom.specVersion).toBe('1.6')
    expect(sbom.components.map(c => c.purl)).toEqual([
      'pkg:npm/%40s/b@2.0.0',
      'pkg:npm/c@2.0.0',
      'pkg:npm/a@1.0.0',
      'pkg:npm/c@1.0.0',
      'pkg:npm/d@1.0.0',
    ])
    expect(sbom.components[0]?.hashes).toEqual([
      { alg: 'SHA-1', content: '010203' },
    ])
    expect(sbom.dependencies[0]).toEqual({
      ref: 'collier-frontend@1.2.3',
      dependsOn: ['pkg:npm/a@1.0.0', 'pkg:npm/%40s/b@2.0.0'],
    })
    expect(sbom.dependencies[1]).toEqual({
      ref: 'pkg:npm/%40s/b@2.0.0',
      dependsOn: ['pkg:npm/a@1.0.0', 'pkg:npm/c@2.0.0'],
    })
  })

  it('covers the real lockfile without devDependencies', () => {
    const root = resolve(__dirname, '..', '..')
    const sbom = buildJsSbom(readFileSync(resolve(root, 'bun.lock'), 'utf8'), {
      appName: 'Collier',
      appVersion: '0.0.0',
    })
    const names = sbom.components.map(c => c.name)
    expect(names).toContain('react')
    expect(names).toContain('@tauri-apps/api')
    expect(names).not.toContain('vitest')
    expect(new Set(sbom.components.map(c => c['bom-ref'])).size).toBe(
      names.length
    )
  })
})

describe('minisign edge cases', () => {
  const box = (comment: string, ...lines: string[]) =>
    Buffer.from(
      [`untrusted comment: ${comment}`, ...lines, ''].join('\n')
    ).toString('base64')
  const keyId = Buffer.from('0102030405060708', 'hex')
  const pair = generateKeyPairSync('ed25519')
  const raw = Buffer.from(
    pair.publicKey.export({ format: 'jwk' }).x ?? '',
    'base64url'
  )
  const publicKey = box(
    'k',
    Buffer.concat([Buffer.from('Ed'), keyId, raw]).toString('base64')
  )

  function legacySignature(data: Buffer, comment = 'file:x') {
    const sig = sign(null, data, pair.privateKey)
    const global = sign(
      null,
      Buffer.concat([sig, Buffer.from(comment)]),
      pair.privateKey
    )
    return box(
      's',
      Buffer.concat([Buffer.from('Ed'), keyId, sig]).toString('base64'),
      `trusted comment: ${comment}`,
      global.toString('base64')
    )
  }

  it('verifies legacy signatures over the raw bytes', () => {
    const data = Buffer.from('raw')
    const signature = parseSignature(legacySignature(data))
    expect(signature.algorithm).toBe('Ed')
    expect(
      verifySignature(parsePublicKey(publicKey), signature, data)
    ).toBeNull()
  })

  it('reads an unencrypted signing key', () => {
    const seed = Buffer.alloc(32, 7)
    const secret = box(
      's',
      Buffer.concat([
        Buffer.from('Ed\0\0B2'),
        Buffer.alloc(48),
        keyId,
        seed,
        raw,
        Buffer.alloc(32),
      ]).toString('base64')
    )
    expect(parsePublicKey(derivePublicKey(secret, '')).key.equals(raw)).toBe(
      true
    )
    const unknown = Buffer.from(
      Buffer.from(secret, 'base64')
        .toString()
        .replace(/\n(.+)\n$/, (_, b64: string) => {
          const bytes = Buffer.from(b64, 'base64')
          bytes.write('Xx', 2, 'latin1')
          return `\n${bytes.toString('base64')}\n`
        })
    ).toString('base64')
    expect(() => derivePublicKey(unknown, '')).toThrow(/unknown key derivation/)
  })

  it('rejects malformed keys and signatures', () => {
    expect(() => parsePublicKey(box('k', 'AAAA'))).toThrow(/unexpected length/)
    expect(() => parseSignature(box('s', 'AAAA'))).toThrow(/unexpected length/)
    const noTrusted = Buffer.from(legacySignature(Buffer.from('x')), 'base64')
      .toString()
      .split('\n')
      .slice(0, 2)
      .join('\n')
    expect(() =>
      parseSignature(Buffer.from(noTrusted).toString('base64'))
    ).toThrow(/no trusted comment/)
  })

  it('ignores trusted comment parts without a value', () => {
    expect(trustedCommentFields('timestamp:1\tnoise\tversion:2')).toEqual({
      timestamp: '1',
      version: '2',
    })
  })

  it('accepts a v-prefixed manifest version and uses the default platforms', async () => {
    const data = Buffer.from('bundle')
    const signature = legacySignature(data, 'version:1.0.0')
    const entry = { url: 'https://example.test/b', signature }
    const result = await checkUpdaterManifest({
      manifest: {
        version: 'v1.0.0',
        platforms: {
          'linux-x86_64': entry,
          'windows-x86_64': entry,
          'darwin-aarch64': entry,
        },
      },
      version: '1.0.0',
      publicKey: parsePublicKey(publicKey),
      download: async () => data,
    })
    expect(result.problems).toEqual([])
    const empty = await checkUpdaterManifest({
      manifest: {},
      version: '1.0.0',
      publicKey: parsePublicKey(publicKey),
      download: async () => data,
    })
    expect(empty.problems).toHaveLength(4)
  })
})

describe('frontend SBOM edge cases', () => {
  it('keeps escaped quotes inside strings', () => {
    expect(parseBunLock('{ "a": "x\\",}", }')).toEqual({ a: 'x",}' })
  })

  it('handles an ident without version and an empty lockfile', () => {
    expect(splitIdent('plain')).toEqual(['plain', ''])
    expect(shippedPackages({})).toEqual([])
  })

  it('skips unresolvable dependencies and unknown hash formats', () => {
    const lock = `{
      "workspaces": { "": { "dependencies": { "a": "1", "missing": "1" } } },
      "packages": {
        "a": ["a@1.0.0", { "dependencies": { "gone": "1", "a": "1", "b": "1" } }, "sha3-xyz"],
        "b": ["b@1.0.0"]
      }
    }`
    const sbom = buildJsSbom(lock, { appName: 'App', appVersion: '1.0.0' })
    expect(sbom.components.map(c => c.name)).toEqual(['a', 'b'])
    expect(sbom.components.slice(0, 1)).toEqual([
      {
        type: 'library',
        'bom-ref': 'pkg:npm/a@1.0.0',
        name: 'a',
        version: '1.0.0',
        purl: 'pkg:npm/a@1.0.0',
        hashes: [],
      },
    ])
    expect(sbom.dependencies[1]).toEqual({
      ref: 'pkg:npm/a@1.0.0',
      dependsOn: ['pkg:npm/b@1.0.0'],
    })
    expect(
      buildJsSbom('{}', { appName: 'App', appVersion: '1' }).components
    ).toEqual([])
    expect(sbom.serialNumber).toMatch(/^urn:uuid:[0-9a-f-]{36}$/)
  })
})
