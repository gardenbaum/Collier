import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import {
  cacheStats,
  cachedWorkspaces,
  installWorkspacePruning,
  touchWorkspace,
  WORKSPACE_CACHE_LIMIT,
} from './workspace-cache'

let client: QueryClient

beforeEach(() => {
  client = new QueryClient()
})

const seed = (path: string) => {
  client.setQueryData(['beads', 'list', path, {}], [])
  client.setQueryData(['beads', 'show', path, 'c-1'], {})
}

describe('workspace-cache', () => {
  it('keeps the most recently used workspaces and drops the rest', () => {
    for (const p of ['/a', '/b', '/c', '/d']) seed(p)
    client.setQueryData(['preferences'], {})
    touchWorkspace(client, '/a')
    touchWorkspace(client, '/c')
    expect(cachedWorkspaces(client)).toEqual(['/c', '/a', '/b', '/d'])

    expect(touchWorkspace(client, '/d', { limit: 2 })).toEqual(['/a', '/b'])
    expect(cachedWorkspaces(client)).toEqual(['/d', '/c'])
    expect(client.getQueryData(['preferences'])).toEqual({})
  })

  it('never drops data a mounted view still reads', () => {
    seed('/a')
    seed('/b')
    const observer = new QueryObserver(client, {
      queryKey: ['beads', 'list', '/a', {}],
      enabled: false,
    })
    const unsubscribe = observer.subscribe(() => undefined)
    touchWorkspace(client, '/b', { limit: 1 })
    expect(client.getQueryData(['beads', 'list', '/a', {}])).toEqual([])
    expect(client.getQueryData(['beads', 'show', '/a', 'c-1'])).toBeUndefined()
    unsubscribe()
  })

  it('keeps the workspace being entered and the one being left', () => {
    // '/a' is the oldest cached workspace; switching back to it from
    // '/c' must not evict it before it is marked as used.
    for (const p of ['/a', '/b', '/c']) seed(p)
    touchWorkspace(client, '/a')
    touchWorkspace(client, '/b')
    touchWorkspace(client, '/c')
    expect(touchWorkspace(client, '/a', { previous: '/c', limit: 2 })).toEqual([
      '/b',
    ])
    expect(cachedWorkspaces(client)).toEqual(['/a', '/c'])
    expect(touchWorkspace(client, '/a', { previous: '/a' })).toEqual([])
  })

  it('counts queries, workspaces and issues in memory', () => {
    client.setQueryData(['beads', 'list', '/a', {}], [{ id: 'x' }, { id: 'y' }])
    client.setQueryData(['beads', 'list', '/b', {}], [{ id: 'z' }])
    client.setQueryData(['beads', 'show', '/a', 'x'], { id: 'x' })
    client.setQueryData(['beads', 'list', '/c', {}], undefined)
    client.setQueryData(['other'], 1)
    expect(cacheStats(client)).toEqual({
      queries: 4,
      workspaces: 2,
      issuesInMemory: 3,
      writesTracked: 0,
    })
  })

  it('stays at the limit after 100 switches, also once «All projects» closes (D03)', async () => {
    vi.useFakeTimers()
    try {
      const stop = installWorkspacePruning(client)
      const paths = Array.from({ length: 10 }, (_, i) => `/p/${i}`)
      // «All projects» holds every list while it is open.
      for (const p of paths) seed(p)
      const observers = paths.map(p =>
        new QueryObserver(client, {
          queryKey: ['beads', 'list', p, {}],
          enabled: false,
        }).subscribe(() => undefined)
      )
      let previous: string | null = null
      for (let i = 0; i < 100; i++) {
        const path = paths[(i * 7) % 10] ?? '/p/0'
        seed(path)
        client.setQueryData(['beads', 'summary', path], { total: 1 })
        touchWorkspace(client, path, { previous })
        previous = path
      }
      expect(cachedWorkspaces(client)).toHaveLength(10)
      for (const unsubscribe of observers) unsubscribe()
      await vi.advanceTimersByTimeAsync(1)
      expect(cachedWorkspaces(client)).toHaveLength(WORKSPACE_CACHE_LIMIT)
      expect(cachedWorkspaces(client)[0]).toBe(previous)
      // Summaries are tiny and stay.
      expect(client.getQueryData(['beads', 'summary', '/p/0'])).toEqual({
        total: 1,
      })
      stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('marks the summary of the workspace being left as stale', () => {
    client.setQueryData(['beads', 'summary', '/a'], { total: 1 })
    touchWorkspace(client, '/b', { previous: '/a' })
    expect(
      client.getQueryState(['beads', 'summary', '/a'])?.isInvalidated
    ).toBe(true)
  })
})
