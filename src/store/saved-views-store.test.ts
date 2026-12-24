import { describe, expect, it } from 'vitest'
import { useSavedViewsStore } from './saved-views-store'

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
