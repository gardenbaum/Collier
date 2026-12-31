/**
 * Only the sync path writes the workspace rows store (Native-02 C2).
 * This test reads every source file under `src/` and fails when a
 * file outside the allowed ones names a write function.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = join(process.cwd(), 'src')

/** Who may name each write function, besides the store itself. */
const WRITERS: Record<string, string[]> = {
  applyBatchToRows: ['hooks/useBeadsRealtimeSync.ts'],
  seedRows: ['lib/watcher-sync.ts'],
  dropWorkspaceRows: ['lib/workspace-cache.ts'],
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      // Test helpers fill the store for the tests.
      return path === join(SRC, 'test') ? [] : sourceFiles(path)
    }
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)
      ? [path]
      : []
  })
}

describe('workspace rows store', () => {
  const files = sourceFiles(SRC).map(path => ({
    name: relative(SRC, path).replaceAll('\\', '/'),
    text: readFileSync(path, 'utf8'),
  }))

  it.each(Object.entries(WRITERS))(
    '%s is named only by the sync path',
    (writer, allowed) => {
      const named = files
        .filter(file => new RegExp(`\\b${writer}\\b`).test(file.text))
        .map(file => file.name)
        .sort()
      expect(named).toEqual([...allowed, 'lib/workspace-rows.ts'].sort())
    }
  )

  it('exports no other function that changes rows', () => {
    const store = files.find(file => file.name === 'lib/workspace-rows.ts')
    const exported = [
      ...(store?.text ?? '').matchAll(/^export (?:const|function) (\w+)/gm),
    ].map(match => match[1])
    expect(exported.sort()).toEqual([
      'applyBatchToRows',
      'dropWorkspaceRows',
      'getWorkspaceRow',
      'getWorkspaceRows',
      'hasWorkspaceRows',
      'resetWorkspaceRowsForTests',
      'rowsLoaderKey',
      'rowsMark',
      'seedRows',
      // Work-01 E: reads the pending ids, writes nothing.
      'useWorkspacePending',
      // Tempo-01 package 7: one row for an issue tab, writes nothing.
      'useWorkspaceRow',
      'useWorkspaceRows',
      'workspaceRowsStats',
    ])
  })
})
