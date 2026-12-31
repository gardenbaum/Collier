import { describe, expect, it } from 'vitest'
import type { ChangeCategories } from '@/lib/bindings'
import {
  classifyBatch,
  isGateList,
  isStaleAfter,
  mergeCategories,
  NO_CHANGES,
} from './watcher-batch'

describe('classifyBatch', () => {
  const at = { session: 2, revision: 5 }
  it.each([
    [undefined, { session: 2, revision: 1, kind: 'baseline' }, 'apply'],
    [undefined, { session: 2, revision: 3, kind: 'delta' }, 'gap'],
    [at, { session: 1, revision: 9, kind: 'baseline' }, 'stale'],
    [at, { session: 2, revision: 4, kind: 'baseline' }, 'stale'],
    [at, { session: 2, revision: 5, kind: 'baseline' }, 'apply'],
    [at, { session: 3, revision: 1, kind: 'baseline' }, 'apply'],
    [at, { session: 3, revision: 2, kind: 'delta' }, 'gap'],
    [at, { session: 2, revision: 5, kind: 'delta' }, 'stale'],
    [at, { session: 2, revision: 6, kind: 'store' }, 'apply'],
    [at, { session: 2, revision: 7, kind: 'delta' }, 'gap'],
  ] as const)('%o + %o → %s', (last, batch, verdict) => {
    expect(classifyBatch(last, batch)).toBe(verdict)
  })
})

describe('categories', () => {
  it('merges flags', () => {
    expect(
      mergeCategories(
        { ...NO_CHANGES, rows: true },
        { ...NO_CHANGES, store: true, labels: true }
      )
    ).toEqual({ ...NO_CHANGES, rows: true, store: true, labels: true })
    expect(
      mergeCategories(
        { ...NO_CHANGES, dependencies: true },
        { ...NO_CHANGES, comments: true }
      )
    ).toEqual({ ...NO_CHANGES, dependencies: true, comments: true })
  })

  it('recognises gate lists', () => {
    expect(isGateList(['beads', 'list', '/r', { issueType: ['gate'] }])).toBe(
      true
    )
    expect(isGateList(['beads', 'list', '/r', { issueType: [] }])).toBe(false)
    expect(
      isGateList(['beads', 'list', '/r', { issueType: ['gate', 'task'] }])
    ).toBe(false)
    expect(isGateList(['beads', 'list', '/r'])).toBe(false)
  })
})

describe('isStaleAfter', () => {
  const ids = new Set(['a'])
  const stale = (key: unknown[], categories: Partial<ChangeCategories>) =>
    isStaleAfter(key, '/r', { ...NO_CHANGES, ...categories }, ids)

  it('ignores other roots and workspaces', () => {
    expect(stale(['other', 'ready', '/r'], { store: true })).toBe(false)
    expect(stale(['beads', 'ready', '/x'], { store: true })).toBe(false)
  })

  it('never marks the rows loader or the facets', () => {
    const all = { rows: true, store: true, dependencies: true }
    expect(stale(['beads', 'rows', '/r'], all)).toBe(false)
    expect(stale(['beads', 'facets', '/r'], all)).toBe(false)
  })

  it('maps each view to the changes it shows', () => {
    const gateList = ['beads', 'list', '/r', { issueType: ['gate'] }]
    expect(stale(gateList, { rows: true })).toBe(false)
    expect(stale(gateList, { store: true })).toBe(true)
    // Gate created with --blocks next to row edits: no store flag.
    expect(stale(gateList, { rows: true, dependencies: true })).toBe(true)
    expect(stale(['beads', 'list', '/r', { status: ['open'] }], {})).toBe(false)
    expect(stale(['beads', 'gates', '/r'], { rows: true })).toBe(false)
    expect(stale(['beads', 'sync-status', '/r'], { rows: true })).toBe(false)
    expect(stale(['beads', 'worktrees', '/r'], { store: true })).toBe(true)
    expect(stale(['beads', 'show', '/r', 'b'], { rows: true })).toBe(false)
    expect(stale(['beads', 'show', '/r', 'b'], { dependencies: true })).toBe(
      true
    )
    expect(stale(['beads', 'comments', '/r', 'a'], { rows: true })).toBe(false)
    expect(stale(['beads', 'comments', '/r', 'a'], { comments: true })).toBe(
      true
    )
    expect(stale(['beads', 'history', '/r', 'a'], { rows: true })).toBe(true)
    expect(stale(['beads', 'history', '/r', 'b'], { rows: true })).toBe(false)
    expect(stale(['beads', 'labels', '/r'], { rows: true })).toBe(false)
    expect(stale(['beads', 'labels', '/r'], { labels: true })).toBe(true)
    expect(stale(['beads', 'statuses', '/r'], { rows: true })).toBe(false)
    expect(stale(['beads', 'graph', '/r'], { rows: true })).toBe(true)
    expect(stale(['beads', 'graph', '/r'], { labels: true })).toBe(false)
    expect(stale(['beads', 'something-new', '/r'], { rows: true })).toBe(true)
  })
})
