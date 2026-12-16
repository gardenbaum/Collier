/**
 * Minisign helpers for the Tauri updater (used by `scripts/release-check.ts`).
 *
 * Tauri stores keys and signatures as base64 of a minisign text file:
 *
 * - public key: `untrusted comment: …\n` + base64(`Ed` | key id (8) | key (32))
 * - signature:  `untrusted comment: …\n` + base64(alg (2) | key id (8) | sig (64))
 *               + `\ntrusted comment: …\n` + base64(global sig (64))
 * - secret key: `untrusted comment: …\n` + base64(`Ed` `Sc` `B2` | salt (32)
 *               | opslimit (8 LE) | memlimit (8 LE) | encrypted keynum (104))
 *
 * Algorithm `ED` signs the BLAKE2b-512 hash of the file (what Tauri
 * produces), `Ed` the raw bytes. The global signature covers
 * `sig | trusted comment`, so a tampered version or file name in the
 * trusted comment is caught too. Everything uses node:crypto only.
 */

import { createHash, createPublicKey, scryptSync, verify } from 'node:crypto'

const PUBLIC_KEY_BYTES = 42
const SIGNATURE_BYTES = 74
const SECRET_KEY_HEADER_BYTES = 54
const ENCRYPTED_KEYNUM_BYTES = 104

export interface MinisignPublicKey {
  /** Raw key id as stored (little endian). */
  keyId: Buffer
  /** Ed25519 public key. */
  key: Buffer
}

export interface MinisignSignature {
  algorithm: 'Ed' | 'ED'
  keyId: Buffer
  signature: Buffer
  trustedComment: string
  globalSignature: Buffer
}

/** Key id the way minisign and Tauri print it (`04837D3BFC71259E`). */
export function formatKeyId(keyId: Buffer): string {
  return Buffer.from(keyId).reverse().toString('hex').toUpperCase()
}

function decodeBox(value: string, what: string): [string, string, ...string[]] {
  const text = Buffer.from(value.trim(), 'base64').toString('utf8')
  const lines = text
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.length > 0)
  if (!lines[0]?.startsWith('untrusted comment:') || lines.length < 2) {
    throw new Error(`${what} is not a base64-encoded minisign file`)
  }
  return lines as [string, string, ...string[]]
}

export function parsePublicKey(value: string): MinisignPublicKey {
  const lines = decodeBox(value, 'Public key')
  const raw = Buffer.from(lines[1], 'base64')
  if (
    raw.length !== PUBLIC_KEY_BYTES ||
    raw.toString('latin1', 0, 2) !== 'Ed'
  ) {
    throw new Error('Public key has an unexpected length or algorithm')
  }
  return { keyId: raw.subarray(2, 10), key: raw.subarray(10) }
}

export function parseSignature(value: string): MinisignSignature {
  const lines = decodeBox(value, 'Signature')
  const raw = Buffer.from(lines[1], 'base64')
  const algorithm = raw.toString('latin1', 0, 2)
  if (
    raw.length !== SIGNATURE_BYTES ||
    (algorithm !== 'Ed' && algorithm !== 'ED')
  ) {
    throw new Error('Signature has an unexpected length or algorithm')
  }
  const trusted = lines[2] ?? ''
  if (!trusted.startsWith('trusted comment:') || !lines[3]) {
    throw new Error('Signature has no trusted comment')
  }
  return {
    algorithm,
    keyId: raw.subarray(2, 10),
    signature: raw.subarray(10),
    trustedComment: trusted.slice('trusted comment:'.length).trim(),
    globalSignature: Buffer.from(lines[3], 'base64'),
  }
}

function ed25519(key: Buffer) {
  return createPublicKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: key.toString('base64url') },
    format: 'jwk',
  })
}

/** Returns `null` when `data` is validly signed, otherwise the reason. */
export function verifySignature(
  publicKey: MinisignPublicKey,
  signature: MinisignSignature,
  data: Buffer
): string | null {
  if (!publicKey.keyId.equals(signature.keyId)) {
    return `signed with key ${formatKeyId(signature.keyId)}, expected ${formatKeyId(publicKey.keyId)}`
  }
  const key = ed25519(publicKey.key)
  const message =
    signature.algorithm === 'ED'
      ? createHash('blake2b512').update(data).digest()
      : data
  if (!verify(null, message, key, signature.signature)) {
    return 'file signature does not match the file'
  }
  const global = Buffer.concat([
    signature.signature,
    Buffer.from(signature.trustedComment, 'utf8'),
  ])
  if (!verify(null, global, key, signature.globalSignature)) {
    return 'trusted comment signature is invalid'
  }
  return null
}

/** Fields of a trusted comment like `timestamp:1\tfile:x\tversion:1.0.0`. */
export function trustedCommentFields(comment: string): Record<string, string> {
  const fields: Record<string, string> = {}
  for (const part of comment.split('\t')) {
    const index = part.indexOf(':')
    if (index > 0) fields[part.slice(0, index)] = part.slice(index + 1)
  }
  return fields
}

/**
 * libsodium's `pickparams` for scrypt (crypto_pwhash_scryptsalsa208sha256),
 * which minisign/rsign use to turn opslimit and memlimit into N, r and p.
 */
export function scryptParams(opslimit: number, memlimit: number) {
  const ops = Math.max(opslimit, 32768)
  const r = 8
  let nLog2 = 1
  let p = 1
  const maxN = ops < memlimit / 32 ? ops / (r * 4) : memlimit / (r * 128)
  while (nLog2 < 63 && 2 ** nLog2 <= maxN / 2) nLog2 += 1
  if (ops >= memlimit / 32) {
    const maxrp = Math.min(Math.floor(ops / 4 / 2 ** nLog2), 0x3fffffff)
    p = Math.max(1, Math.floor(maxrp / r))
  }
  return { N: 2 ** nLog2, r, p }
}

/**
 * Derives the public key (in the base64 format of `tauri.conf.json`)
 * from a Tauri signing key and its password. A wrong password yields a
 * different, random-looking key, so callers compare the result with the
 * expected key rather than trusting it blindly.
 */
export function derivePublicKey(secretKey: string, password: string): string {
  const lines = decodeBox(secretKey, 'Signing key')
  const raw = Buffer.from(lines[1], 'base64')
  if (
    raw.length !== SECRET_KEY_HEADER_BYTES + ENCRYPTED_KEYNUM_BYTES ||
    raw.toString('latin1', 0, 2) !== 'Ed'
  ) {
    throw new Error('Signing key has an unexpected length or algorithm')
  }
  const kdf = raw.toString('latin1', 2, 4)
  let keynum = raw.subarray(SECRET_KEY_HEADER_BYTES)
  if (kdf === 'Sc') {
    const salt = raw.subarray(6, 38)
    const { N, r, p } = scryptParams(
      Number(raw.readBigUInt64LE(38)),
      Number(raw.readBigUInt64LE(46))
    )
    const stream = scryptSync(password, salt, ENCRYPTED_KEYNUM_BYTES, {
      N,
      r,
      p,
      maxmem: 256 * N * r,
    })
    keynum = Buffer.from(keynum.map((byte, i) => byte ^ stream.readUInt8(i)))
  } else if (kdf !== '\0\0') {
    throw new Error(`Signing key uses an unknown key derivation (${kdf})`)
  }
  const keyId = keynum.subarray(0, 8)
  // The 64-byte Ed25519 secret key ends with the public key.
  const publicKey = keynum.subarray(40, 72)
  const box = Buffer.concat([Buffer.from('Ed', 'latin1'), keyId, publicKey])
  const file = `untrusted comment: minisign public key: ${formatKeyId(keyId)}\n${box.toString('base64')}\n`
  return Buffer.from(file, 'utf8').toString('base64')
}

export interface UpdaterManifest {
  version?: unknown
  platforms?: Record<string, { url?: unknown; signature?: unknown }>
}

/** Platforms every Collier release must offer to the updater. */
export const REQUIRED_UPDATER_PLATFORMS = [
  'linux-x86_64',
  'windows-x86_64',
  'darwin-aarch64',
] as const

export interface ManifestCheckOptions {
  manifest: UpdaterManifest
  /** Bare version, e.g. `0.3.0`. */
  version: string
  publicKey: MinisignPublicKey
  requiredPlatforms?: readonly string[]
  /** Downloads an update bundle the way the updater does. */
  download: (url: string) => Promise<Buffer>
}

export interface ManifestCheckResult {
  problems: string[]
  /** Platform → `ok` line, for the log. */
  verified: string[]
}

/**
 * Checks `latest.json` the way an installed app would use it: every
 * required platform is present, the manifest and each signature carry
 * the release version, each URL downloads, and each download verifies
 * against the given public key. Each URL is downloaded once.
 */
export async function checkUpdaterManifest(
  options: ManifestCheckOptions
): Promise<ManifestCheckResult> {
  const { manifest, version, publicKey, download } = options
  const required = options.requiredPlatforms ?? REQUIRED_UPDATER_PLATFORMS
  const problems: string[] = []
  const verified: string[] = []
  if (manifest.version !== version && manifest.version !== `v${version}`) {
    problems.push(
      `latest.json has version ${String(manifest.version)}, expected ${version}`
    )
  }
  const platforms = manifest.platforms ?? {}
  for (const name of required) {
    if (!platforms[name]) problems.push(`latest.json lacks platform ${name}`)
  }
  const downloads = new Map<string, Promise<Buffer>>()
  for (const [name, entry] of Object.entries(platforms)) {
    if (typeof entry.url !== 'string' || typeof entry.signature !== 'string') {
      problems.push(`${name}: url or signature missing`)
      continue
    }
    let signature: MinisignSignature
    try {
      signature = parseSignature(entry.signature)
    } catch (error) {
      problems.push(`${name}: ${(error as Error).message}`)
      continue
    }
    const signedVersion = trustedCommentFields(signature.trustedComment).version
    if (signedVersion !== undefined && signedVersion !== version) {
      problems.push(`${name}: signature is for version ${signedVersion}`)
    }
    const url = entry.url
    let pending = downloads.get(url)
    if (!pending) {
      pending = download(url)
      downloads.set(url, pending)
    }
    let data: Buffer
    try {
      data = await pending
    } catch (error) {
      problems.push(`${name}: download failed (${(error as Error).message})`)
      continue
    }
    const reason = verifySignature(publicKey, signature, data)
    if (reason) {
      problems.push(`${name}: ${reason}`)
    } else {
      verified.push(`${name}: ${data.length} bytes, signature ok`)
    }
  }
  return { problems, verified }
}
