#!/usr/bin/env bun
/**
 * `bun run release [--dry-run] vX.Y.Z` — bump, commit, push and start the
 * release workflow in one step. The logic lives in `./release-lib`; this
 * file only wires it to the real process, file system and commands.
 */
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { release } from './release-lib'

process.chdir(fileURLToPath(new URL('..', import.meta.url)))

process.exitCode = release(process.argv.slice(2), {
  run: (command, args, options = {}) => {
    const result = spawnSync(command, args, {
      encoding: 'utf8',
      stdio: options.inherit === true ? 'inherit' : 'pipe',
    })
    return {
      status: result.error === undefined ? (result.status ?? 1) : 127,
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? result.error?.message ?? '',
    }
  },
  readFile: path => readFileSync(path, 'utf8'),
  writeFile: (path, content) => writeFileSync(path, content),
  log: message => console.log(message),
  error: message => console.error(message),
})
