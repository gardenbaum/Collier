/**
 * Work-01 B (Collier-mro.2.3): the issue sort is persisted per
 * workspace and swapped with the workspace.
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { useIssueSortStore } from './issue-sort-store'
import { attachToWorkspaceStore } from './attach-to-workspace-store'
import { makeWorkspaceStub } from '@/test/workspace-stub'

const STORAGE_KEY = 'collier-issue-sort'

function reset(): void {
  localStorage.removeItem(STORAGE_KEY)
  useIssueSortStore.setState({
    sort: null,
    _activeRepoPath: null,
    _persistedByRepo: {},
  })
}

describe('useIssueSortStore', () => {
  beforeEach(reset)

  it('toggles: a new column starts ascending, the same column flips', () => {
    const { toggleSort } = useIssueSortStore.getState()
    toggleSort('priority')
    expect(useIssueSortStore.getState().sort).toEqual({
      key: 'priority',
      direction: 'asc',
    })
    toggleSort('priority')
    expect(useIssueSortStore.getState().sort).toEqual({
      key: 'priority',
      direction: 'desc',
    })
    toggleSort('priority')
    expect(useIssueSortStore.getState().sort).toEqual({
      key: 'priority',
      direction: 'asc',
    })
    toggleSort('status')
    expect(useIssueSortStore.getState().sort).toEqual({
      key: 'status',
      direction: 'asc',
    })
  })

  it('without a workspace the sort is not stored per repository', () => {
    useIssueSortStore.getState().setSort({ key: 'status', direction: 'desc' })
    expect(useIssueSortStore.getState()._persistedByRepo).toEqual({})
  })

  it('keeps one sort per workspace and swaps it with the workspace', () => {
    const workspace = makeWorkspaceStub('/a')
    const detach = attachToWorkspaceStore(workspace, useIssueSortStore)

    useIssueSortStore.getState().setSort({ key: 'priority', direction: 'desc' })
    workspace.setRepoPath('/b')
    expect(useIssueSortStore.getState().sort).toBeNull()
    useIssueSortStore.getState().toggleSort('status')

    workspace.setRepoPath('/a')
    expect(useIssueSortStore.getState().sort).toEqual({
      key: 'priority',
      direction: 'desc',
    })
    workspace.setRepoPath('/b')
    expect(useIssueSortStore.getState().sort).toEqual({
      key: 'status',
      direction: 'asc',
    })
    workspace.setRepoPath(null)
    expect(useIssueSortStore.getState().sort).toBeNull()
    detach()
  })

  it('writes the per-workspace sorts to localStorage (survives a restart)', () => {
    useIssueSortStore.getState()._setActiveRepoPath('/a')
    useIssueSortStore.getState().setSort({ key: 'id', direction: 'asc' })

    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')
    expect(stored.state).toEqual({
      byRepo: { '/a': { key: 'id', direction: 'asc' } },
    })
  })

  it('rehydrates the stored sorts', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        state: { byRepo: { '/r': { key: 'status', direction: 'desc' } } },
        version: 1,
      })
    )
    await useIssueSortStore.persist.rehydrate()
    useIssueSortStore.getState()._setActiveRepoPath('/r')
    expect(useIssueSortStore.getState().sort).toEqual({
      key: 'status',
      direction: 'desc',
    })
  })

  it('rehydrates an empty store from a missing entry', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ state: {}, version: 1 }))
    await useIssueSortStore.persist.rehydrate()
    expect(useIssueSortStore.getState()._persistedByRepo).toEqual({})
  })
})
