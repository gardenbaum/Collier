import { describe, expect, it } from 'vitest'
import { applySavedViewAt, useSavedViewsStore } from './saved-views-store'
import { useWorkspaceStore } from './workspace-store'
import { useIssueSortStore } from './issue-sort-store'
import type { IssueFilter } from './issue-filter-store'

describe('saved-views-store migrate', () => {
  it('converts the "P0".."P4" filter priorities of v1 views to numbers', () => {
    const migrate = useSavedViewsStore.persist.getOptions().migrate
    if (!migrate) throw new Error('migrate fn is not exposed')
    const view = {
      id: 'v-1',
      name: 'Urgent',
      sort: null,
      filter: { status: ['open'], type: [], labels: [], assignees: [] },
    }
    expect(
      migrate(
        {
          byRepo: {
            '/repo-a': [
              {
                ...view,
                filter: { ...view.filter, priority: ['P0', 'P1', 'x'] },
              },
            ],
          },
        },
        1
      )
    ).toEqual({
      byRepo: {
        '/repo-a': [{ ...view, filter: { ...view.filter, priority: [0, 1] } }],
      },
    })
  })
})

describe('saved-views-store rename, move and apply (Work-01)', () => {
  const REPO = '/tmp/repo'
  const filter: IssueFilter = {
    status: [],
    priority: [],
    type: [],
    labels: [],
    assignees: [],
  }

  it('renames unless the name is empty or taken, and reorders', () => {
    useSavedViewsStore.setState({ byRepo: {} })
    const store = useSavedViewsStore.getState()
    const a = store.saveView(REPO, 'A', filter, null)
    const b = store.saveView(REPO, 'B', filter, null)
    expect(store.renameView(REPO, a.id, '  ')).toBe(false)
    expect(store.renameView(REPO, a.id, 'B')).toBe(false)
    expect(store.renameView(REPO, a.id, ' Mine ')).toBe(true)
    store.moveView(REPO, b.id, -1)
    store.moveView(REPO, b.id, -1)
    expect(
      useSavedViewsStore.getState().byRepo[REPO]?.map(v => v.name)
    ).toEqual(['B', 'Mine'])
  })

  it('applies the n-th view of the open workspace', () => {
    useSavedViewsStore.setState({ byRepo: {} })
    useWorkspaceStore.setState({ repoPath: REPO, activeView: 'ready' })
    useSavedViewsStore
      .getState()
      .saveView(REPO, 'Sorted', filter, { key: 'id', direction: 'asc' })
    expect(applySavedViewAt(2)).toBe(false)
    expect(applySavedViewAt(1)).toBe(true)
    expect(useWorkspaceStore.getState().activeView).toBe('list')
    expect(useIssueSortStore.getState().sort).toEqual({
      key: 'id',
      direction: 'asc',
    })
  })
})
