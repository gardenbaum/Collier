import { describe, expect, it } from 'vitest'
import type { ChangeCategories } from '@/lib/bindings'
import type { IssueRow } from '@/lib/tauri-bindings'
import { issueRow } from '@/test/issue-rows'
import {
  applyBaseline,
  applyRows,
  classifyBatch,
  isGateList,
  isStaleAfter,
  isUnfilteredList,
  mergeCategories,
  NO_CHANGES,
} from './watcher-batch'

const row = (id: string, title = 'T'): IssueRow => issueRow({ id, title })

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

describe('applyRows', () => {
  it('returns the same list when nothing changes', () => {
    const list = [row('a')]
    expect(
      applyRows(list, new Map([['a', list[0] as IssueRow]]), new Set())
    ).toBe(list)
    expect(applyRows(list, new Map(), new Set(['zz']))).toBe(list)
  })

  it('replaces, appends and drops rows in one pass', () => {
    const a = row('a')
    const next = applyRows(
      [a, row('b'), row('c')],
      new Map([
        ['b', row('b', 'B2')],
        ['d', row('d')],
        ['c', row('c', 'gone anyway')],
      ]),
      new Set(['c'])
    )
    expect(next.map(i => [i.id, i.title])).toEqual([
      ['a', 'T'],
      ['b', 'B2'],
      ['d', 'T'],
    ])
    expect(next[0]).toBe(a)
  })
})

describe('applyRows with an order', () => {
  const list = [row('a'), row('b'), row('c')]

  it('puts a created row where bd lists it', () => {
    const x = row('x')
    const next = applyRows(list, new Map([['x', x]]), new Set(), [
      'x',
      'a',
      'b',
      'c',
    ])
    expect(next.map(r => r.id)).toEqual(['x', 'a', 'b', 'c'])
    // Untouched rows keep their object.
    expect(next[1]).toBe(list[0])
  })

  it('equals the baseline order after edits, creations and deletions', () => {
    const b2 = row('b', 'B2')
    const d = row('d')
    const next = applyRows(
      list,
      new Map([
        ['b', b2],
        ['d', d],
      ]),
      new Set(['a']),
      ['d', 'c', 'b']
    )
    expect(next).toEqual([d, list[2], b2])
  })

  it('returns the list itself when rows and order are unchanged', () => {
    expect(applyRows(list, new Map(), new Set(), ['a', 'b', 'c'])).toBe(list)
  })

  it('keeps a row the order does not name, at the end', () => {
    const next = applyRows(list, new Map(), new Set(), ['c', 'a'])
    expect(next.map(r => r.id)).toEqual(['c', 'a', 'b'])
  })
})

describe('applyBaseline', () => {
  it('reuses equal rows, keeps rows with a write in flight, adds new ones', () => {
    const same = row('a')
    const mine = row('b', 'mine')
    const next = applyBaseline(
      [same, mine, row('c', 'old')],
      [row('a'), row('b', 'watcher'), row('c', 'new'), row('d')],
      id => id === 'b'
    )
    expect(next[0]).toBe(same)
    expect(next[1]).toBe(mine)
    expect(next.map(i => i.title)).toEqual(['T', 'mine', 'new', 'T'])
    expect(applyBaseline(undefined, [row('x')], () => false)).toHaveLength(1)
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

  it('recognises unfiltered and gate lists', () => {
    expect(isUnfilteredList(['beads', 'list', '/r', {}])).toBe(true)
    expect(
      isUnfilteredList(['beads', 'list', '/r', { status: undefined }])
    ).toBe(true)
    expect(isUnfilteredList(['beads', 'list', '/r'])).toBe(false)
    expect(isUnfilteredList(['beads', 'list', '/r', null])).toBe(false)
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

  it('never marks the patched list', () => {
    expect(stale(['beads', 'list', '/r', {}], { store: true })).toBe(false)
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
