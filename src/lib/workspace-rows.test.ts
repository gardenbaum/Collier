import { describe, expect, it } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import type { IssueRow } from '@/lib/tauri-bindings'
import { issueRow } from '@/test/issue-rows'
import { watcherBatch } from '@/test/workspace-rows'
import {
  applyBatchToRows,
  dropWorkspaceRows,
  getWorkspaceRow,
  getWorkspaceRows,
  hasWorkspaceRows,
  resetWorkspaceRowsForTests,
  rowsMark,
  seedRows,
  useWorkspacePending,
  useWorkspaceRows,
  workspaceRowsStats,
} from './workspace-rows'

const R = '/r'
const row = (id: string, title = 'T'): IssueRow => issueRow({ id, title })
const baseline = (rows: IssueRow[], pending: string[] = []) =>
  applyBatchToRows(
    watcherBatch(R, { kind: 'baseline', upserts: rows, pending })
  )
const delta = (fields: Parameters<typeof watcherBatch>[1]) =>
  applyBatchToRows(watcherBatch(R, { kind: 'delta', ...fields }))
const ids = () => getWorkspaceRows(R)?.map(r => r.id)
const titles = () => getWorkspaceRows(R)?.map(r => r.title)

describe('workspace rows: reading', () => {
  it('has nothing before a baseline or a seed', () => {
    expect(getWorkspaceRows(R)).toBeUndefined()
    expect(getWorkspaceRow(R, 'a')).toBeUndefined()
    expect(hasWorkspaceRows(R)).toBe(false)
    expect(rowsMark(R)).toBe(0)
    expect(workspaceRowsStats()).toEqual({
      workspaces: [],
      rows: 0,
      pending: 0,
    })
  })

  it('keeps the array until the next change', () => {
    baseline([row('a'), row('b')])
    const first = getWorkspaceRows(R)
    expect(getWorkspaceRows(R)).toBe(first)
    delta({ upserts: [row('a', 'new')] })
    expect(getWorkspaceRows(R)).not.toBe(first)
    expect(getWorkspaceRow(R, 'a')?.title).toBe('new')
  })

  it('re-renders a component on a change, and only then', () => {
    let renders = 0
    const view = renderHook(() => {
      renders += 1
      return useWorkspaceRows(R)
    })
    expect(view.result.current).toEqual({
      rows: [],
      loaded: false,
      pending: new Set(),
      cachedAt: null,
    })
    act(() => void baseline([row('a')], ['a']))
    expect(view.result.current.loaded).toBe(true)
    expect(view.result.current.rows.map(r => r.id)).toEqual(['a'])
    expect(view.result.current.pending.has('a')).toBe(true)
    const before = renders
    // The same rows and pending ids again: nothing to render.
    act(() => void baseline([row('a')], ['a']))
    act(() => void delta({ upserts: [row('a')], pending: ['a'] }))
    expect(renders).toBe(before)
    // Another workspace's batch doesn't concern this view.
    act(
      () =>
        void applyBatchToRows(
          watcherBatch('/other', { kind: 'baseline', upserts: [row('x')] })
        )
    )
    expect(renders).toBe(before)
    view.unmount()
  })

  it('reads nothing for no workspace', () => {
    const view = renderHook(() => useWorkspaceRows(null))
    expect(view.result.current.loaded).toBe(false)
    view.unmount()
  })
})

describe('workspace rows: a delta', () => {
  it('needs rows to build on', () => {
    expect(() => delta({ upserts: [row('a')] })).toThrow(/baseline/)
    expect(() => delta({ kind: 'store' })).toThrow(/baseline/)
    expect(rowsMark(R)).toBe(0)
    expect(hasWorkspaceRows(R)).toBe(false)
  })

  it('replaces a row in place and keeps every other row object', () => {
    const [a, b, c] = [row('a'), row('b'), row('c')]
    baseline([a, b, c])
    const named = delta({ upserts: [row('b', 'new')] })
    expect([...named]).toEqual(['b'])
    const rows = getWorkspaceRows(R) ?? []
    expect(rows.map(r => r.title)).toEqual(['T', 'new', 'T'])
    expect(rows[0]).toBe(a)
    expect(rows[2]).toBe(c)
  })

  it('keeps the object of a row sent again unchanged', () => {
    const a = row('a')
    baseline([a])
    const before = getWorkspaceRows(R)
    delta({ upserts: [row('a')] })
    expect(getWorkspaceRows(R)).toBe(before)
    expect(getWorkspaceRow(R, 'a')).toBe(a)
  })

  it('appends created rows in upsert order and drops deleted ones', () => {
    baseline([row('a'), row('b'), row('c')])
    const named = delta({
      upserts: [row('y'), row('x')],
      created: ['y', 'x'],
      deleted: ['b', 'zz'],
    })
    expect([...named].sort()).toEqual(['b', 'x', 'y', 'zz'])
    expect(ids()).toEqual(['a', 'c', 'y', 'x'])
    expect(getWorkspaceRow(R, 'b')).toBeUndefined()
  })

  it('lets a deletion win over an upsert of the same id', () => {
    baseline([row('a')])
    delta({ upserts: [row('a', 'new'), row('n')], deleted: ['a', 'n'] })
    expect(ids()).toEqual([])
  })

  it('puts the rows in the order the batch gives', () => {
    baseline([row('a'), row('b')])
    delta({ upserts: [row('x')], created: ['x'], order: ['x', 'a', 'b'] })
    expect(ids()).toEqual(['x', 'a', 'b'])
    // An order that changes nothing keeps the array.
    const before = getWorkspaceRows(R)
    delta({ order: ['x', 'a', 'b'] })
    expect(getWorkspaceRows(R)).toBe(before)
    // A pure reorder, and a row the order doesn't name stays last.
    // An id the list doesn't hold is skipped.
    delta({ order: ['b', 'ghost', 'x'] })
    expect(ids()).toEqual(['b', 'x', 'a'])
  })
})

describe('workspace rows: a baseline', () => {
  it('replaces the list and reuses the object of every equal row', () => {
    const same = row('a')
    baseline([same, row('b', 'old'), row('gone')])
    baseline([row('a'), row('b', 'new'), row('d')])
    const rows = getWorkspaceRows(R) ?? []
    expect(rows[0]).toBe(same)
    expect(titles()).toEqual(['T', 'new', 'T'])
    expect(ids()).toEqual(['a', 'b', 'd'])
    expect(getWorkspaceRow(R, 'gone')).toBeUndefined()
  })

  it('follows a new order of the same rows', () => {
    baseline([row('a'), row('b')])
    baseline([row('b'), row('a')])
    expect(ids()).toEqual(['b', 'a'])
  })

  it('loads an empty workspace', () => {
    baseline([])
    expect(getWorkspaceRows(R)).toEqual([])
    expect(hasWorkspaceRows(R)).toBe(true)
  })
})

describe('workspace rows: pending ids', () => {
  it('follow every batch, a store batch included', () => {
    baseline([row('a'), row('b')], ['a'])
    const view = renderHook(() => useWorkspaceRows(R))
    expect([...view.result.current.pending]).toEqual(['a'])
    const rows = view.result.current.rows
    act(
      () =>
        void applyBatchToRows(
          watcherBatch(R, { kind: 'store', pending: ['a', 'b'] })
        )
    )
    expect([...view.result.current.pending].sort()).toEqual(['a', 'b'])
    expect(view.result.current.rows).toEqual(rows)
    expect(workspaceRowsStats().pending).toBe(2)
    act(() => void delta({ pending: [] }))
    expect(view.result.current.pending.size).toBe(0)
    view.unmount()
  })
})

describe('workspace rows: useWorkspacePending (Work-01)', () => {
  it('re-renders only when the pending ids change', () => {
    baseline([row('a'), row('b')], ['a'])
    let renders = 0
    const view = renderHook(() => {
      renders++
      return useWorkspacePending(R)
    })
    expect([...view.result.current]).toEqual(['a'])
    const before = renders
    act(() => void delta({ upserts: [row('b', 'new title')], pending: ['a'] }))
    expect(renders).toBe(before)
    act(() => void delta({ pending: [] }))
    expect(view.result.current.size).toBe(0)
    view.unmount()
    const none = renderHook(() => useWorkspacePending(null))
    expect(none.result.current.size).toBe(0)
    const unknown = renderHook(() => useWorkspacePending('/nowhere'))
    expect(unknown.result.current.size).toBe(0)
  })
})

describe('workspace rows: a seed', () => {
  it('fills a workspace no batch has reached', () => {
    expect(seedRows(R, [row('a')], rowsMark(R))).toBe(true)
    expect(ids()).toEqual(['a'])
    expect(rowsMark(R)).toBe(0)
    // Without a watcher a later load replaces it.
    expect(seedRows(R, [row('a'), row('b')], rowsMark(R))).toBe(true)
    expect(ids()).toEqual(['a', 'b'])
  })

  it('loses against a baseline that arrived while it loaded', () => {
    const mark = rowsMark(R)
    baseline([row('a', 'watcher')])
    expect(seedRows(R, [row('a', 'older')], mark)).toBe(false)
    expect(titles()).toEqual(['watcher'])
  })

  it('is replaced by the baseline that follows it', () => {
    seedRows(R, [row('a', 'seed')], rowsMark(R))
    baseline([row('a', 'watcher')])
    expect(titles()).toEqual(['watcher'])
    expect(rowsMark(R)).toBe(1)
  })

  it('lets a delta build on it', () => {
    seedRows(R, [row('a')], 0)
    delta({ upserts: [row('b')], created: ['b'] })
    expect(ids()).toEqual(['a', 'b'])
  })
})

describe('workspace rows: bounds', () => {
  it('forgets a workspace no view reads', () => {
    baseline([row('a')])
    applyBatchToRows(
      watcherBatch('/other', {
        kind: 'baseline',
        upserts: [row('x'), row('y')],
      })
    )
    expect(workspaceRowsStats()).toEqual({
      workspaces: [R, '/other'],
      rows: 3,
      pending: 0,
    })
    expect(dropWorkspaceRows('/other')).toBe(true)
    expect(workspaceRowsStats()).toEqual({
      workspaces: [R],
      rows: 1,
      pending: 0,
    })
    expect(rowsMark('/other')).toBe(0)
  })

  it('keeps the rows a mounted view reads', () => {
    baseline([row('a')])
    const view = renderHook(() => useWorkspaceRows(R))
    expect(dropWorkspaceRows(R)).toBe(false)
    expect(ids()).toEqual(['a'])
    view.unmount()
    expect(dropWorkspaceRows(R)).toBe(true)
    expect(getWorkspaceRows(R)).toBeUndefined()
  })

  it('shows mounted views the reset between tests', () => {
    baseline([row('a')])
    const view = renderHook(() => useWorkspaceRows(R))
    act(() => resetWorkspaceRowsForTests())
    expect(view.result.current.loaded).toBe(false)
    view.unmount()
  })
})
