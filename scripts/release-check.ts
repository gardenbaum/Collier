#!/usr/bin/env bun
/**
 * Release checks run by .github/workflows/release.yml (see
 * docs/developer/releases.md, section "Release safeguards").
 *
 *   bun scripts/release-check.ts signing-key [--previous <tauri.conf.json>]
 *     Derives the public key from TAURI_SIGNING_PRIVATE_KEY (+ _PASSWORD)
 *     and fails unless it equals plugins.updater.pubkey. With --previous,
 *     warns when the last release embedded a different key.
 *
 *   bun scripts/release-check.ts updater <latest.json> <version>
 *     Downloads every bundle in latest.json like the updater does and
 *     verifies its signature against plugins.updater.pubkey. GH_TOKEN is
 *     sent to api.github.com so draft assets can be read.
 *
 *   bun scripts/release-check.ts sbom-js <out.json>
 *     Writes a CycloneDX SBOM of the shipped frontend packages.
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildJsSbom } from './sbom-lib'
import {
  checkUpdaterManifest,
  derivePublicKey,
  formatKeyId,
  parsePublicKey,
  type UpdaterManifest,
} from './updater-signing'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const TAURI_CONF = resolve(ROOT, 'src-tauri/tauri.conf.json')

function annotate(level: 'error' | 'warning' | 'notice', message: string) {
  const prefix = process.env.GITHUB_ACTIONS ? `::${level}::` : `${level}: `
  console.log(`${prefix}${message}`)
}

function readConf(path: string) {
  return JSON.parse(readFileSync(path, 'utf8')) as {
    version: string
    productName: string
    plugins?: { updater?: { pubkey?: string } }
  }
}

function embeddedPubkey(path = TAURI_CONF): string {
  const pubkey = readConf(path).plugins?.updater?.pubkey
  if (!pubkey) throw new Error(`${path} has no plugins.updater.pubkey`)
  return pubkey
}

function signingKey(args: string[]): number {
  const secret = process.env.TAURI_SIGNING_PRIVATE_KEY?.trim()
  const expected = parsePublicKey(embeddedPubkey())
  console.log(
    `tauri.conf.json embeds updater key ${formatKeyId(expected.keyId)}`
  )

  const previousIndex = args.indexOf('--previous')
  const previousPath = previousIndex >= 0 ? args[previousIndex + 1] : undefined
  if (previousPath) {
    const previous = parsePublicKey(embeddedPubkey(previousPath))
    if (!previous.key.equals(expected.key)) {
      annotate(
        'warning',
        `The updater key changes from ${formatKeyId(previous.keyId)} (last release) to ${formatKeyId(expected.keyId)}. Installed copies of the last release reject this update; their users must install it by hand once.`
      )
    } else {
      console.log('Same updater key as the last release.')
    }
  }

  if (!secret) {
    annotate(
      'warning',
      'No updater signing key secret; this release ships without updater artefacts.'
    )
    return 0
  }
  const derived = derivePublicKey(
    secret,
    process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? ''
  )
  const actual = parsePublicKey(derived)
  if (actual.key.equals(expected.key) && actual.keyId.equals(expected.keyId)) {
    console.log(
      `Signing key ${formatKeyId(actual.keyId)} matches tauri.conf.json.`
    )
    return 0
  }
  annotate(
    'error',
    `The signing key secret (key ${formatKeyId(actual.keyId)}) does not match plugins.updater.pubkey (key ${formatKeyId(expected.keyId)}). Installed apps would reject every update with "Invalid signature". If the password is right, set plugins.updater.pubkey in src-tauri/tauri.conf.json to: ${derived}`
  )
  return 1
}

async function download(url: string): Promise<Buffer> {
  const headers: Record<string, string> = { Accept: 'application/octet-stream' }
  const token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN
  if (token && new URL(url).hostname === 'api.github.com') {
    headers.Authorization = `Bearer ${token}`
  }
  const response = await fetch(url, { headers, redirect: 'follow' })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

async function updater(args: string[]): Promise<number> {
  const [manifestPath, rawVersion] = args
  if (!manifestPath || !rawVersion) {
    console.error('Usage: release-check.ts updater <latest.json> <version>')
    return 2
  }
  const version = rawVersion.replace(/^v/, '')
  const manifest = JSON.parse(
    readFileSync(manifestPath, 'utf8')
  ) as UpdaterManifest
  const publicKey = parsePublicKey(embeddedPubkey())
  const { problems, verified } = await checkUpdaterManifest({
    manifest,
    version,
    publicKey,
    download,
  })
  for (const line of verified) console.log(`ok  ${line}`)
  for (const problem of problems) annotate('error', `Updater check: ${problem}`)
  if (problems.length === 0) {
    console.log(
      `latest.json for ${version} verifies against key ${formatKeyId(publicKey.keyId)}.`
    )
  }
  return problems.length === 0 ? 0 : 1
}

function sbomJs(args: string[]): number {
  const [out] = args
  if (!out) {
    console.error('Usage: release-check.ts sbom-js <out.json>')
    return 2
  }
  const conf = readConf(TAURI_CONF)
  const sbom = buildJsSbom(readFileSync(resolve(ROOT, 'bun.lock'), 'utf8'), {
    appName: conf.productName,
    appVersion: conf.version,
  })
  writeFileSync(out, `${JSON.stringify(sbom, null, 2)}\n`)
  console.log(`Wrote ${out} with ${sbom.components.length} components.`)
  return 0
}

async function main(): Promise<number> {
  const [command, ...args] = process.argv.slice(2)
  switch (command) {
    case 'signing-key':
      return signingKey(args)
    case 'updater':
      return updater(args)
    case 'sbom-js':
      return sbomJs(args)
    default:
      console.error('Usage: release-check.ts <signing-key|updater|sbom-js> …')
      return 2
  }
}

process.exit(await main())
