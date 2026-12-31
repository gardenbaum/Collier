/**
 * Test helper for the workspace rows store (`lib/workspace-rows`):
 * put rows there the way a finished first load does. Views read the
 * list from the store, so a test that used to fill the list query
 * (`['beads', 'list', cwd, {}]`) calls this instead.
 *
 * The store is module state; `src/test/setup.ts` empties it before
 * every test.
 */
import type { WatcherBatch } from '@/lib/bindings'
import type { IssueRow } from '@/lib/tauri-bindings'
import { rowsMark, seedRows } from '@/lib/workspace-rows'

/** Fill `cwd` with `rows` (replaces what a seed put there before). */
export function seedWorkspaceRows(cwd: string, rows: IssueRow[]): void {
  seedRows(cwd, rows, rowsMark(cwd))
}

/** A watcher batch for `cwd`; state only what the test is about. */
export function watcherBatch(
  cwd: string,
  fields: Partial<WatcherBatch> = {}
): WatcherBatch {
  return {
    repoPath: cwd,
    session: 1,
    revision: 1,
    kind: 'delta',
    upserts: [],
    created: [],
    deleted: [],
    pending: [],
    activity: [],
    categories: {
      rows: false,
      dependencies: false,
      labels: false,
      comments: false,
      store: false,
    },
    ...fields,
  }
}
