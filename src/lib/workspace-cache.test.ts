import { beforeEach, describe, expect, it } from 'vitest'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { cacheStats, cachedWorkspaces, touchWorkspace } from './workspace-cache'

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

    expect(touchWorkspace(client, '/d', 2)).toEqual(['/a', '/b'])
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
    touchWorkspace(client, '/b', 1)
    expect(client.getQueryData(['beads', 'list', '/a', {}])).toEqual([])
    expect(client.getQueryData(['beads', 'show', '/a', 'c-1'])).toBeUndefined()
    unsubscribe()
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
    })
  })
})
