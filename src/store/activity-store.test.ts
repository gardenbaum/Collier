import { describe, it, expect, beforeEach } from 'vitest'
import {
  ACTIVITY_LIMIT,
  ACTIVITY_REPO_LIMIT,
  useActivityStore,
} from './activity-store'
import type { ActivityEntry } from '@/lib/activity'

function entry(n: number): ActivityEntry {
  return {
    key: String(n),
    issueId: `c-${n}`,
    title: 't',
    kind: 'created',
    at: n,
    changes: [],
  }
}

beforeEach(() => useActivityStore.setState({ byRepo: {} }))

describe('activity-store', () => {
  it('keeps the newest entries first, per workspace, up to the limit', () => {
    const { recordMany } = useActivityStore.getState()
    // One batch, oldest first, plus a second batch.
    recordMany(
      '/a',
      Array.from({ length: ACTIVITY_LIMIT }, (_, n) => entry(n))
    )
    recordMany(
      '/a',
      [0, 1, 2, 3, 4].map(n => entry(ACTIVITY_LIMIT + n))
    )
    recordMany('/b', [entry(1)])
    recordMany('/b', [])

    const a = useActivityStore.getState().byRepo['/a'] ?? []
    expect(a).toHaveLength(ACTIVITY_LIMIT)
    expect(a[0]?.at).toBe(ACTIVITY_LIMIT + 4)
    expect(useActivityStore.getState().byRepo['/b']).toHaveLength(1)
  })

  it('clears one workspace only', () => {
    const { recordMany, clear } = useActivityStore.getState()
    recordMany('/a', [entry(1)])
    recordMany('/b', [entry(2)])
    clear('/a')
    expect(useActivityStore.getState().byRepo['/a']).toEqual([])
    expect(useActivityStore.getState().byRepo['/b']).toHaveLength(1)
  })

  it('keeps feeds of the most recently active workspaces only', () => {
    const { recordMany } = useActivityStore.getState()
    for (let i = 0; i < 100; i++) {
      recordMany(`/w/${i % 12}`, [entry(i)])
    }
    // /w/0 was active again after the others: it stays.
    recordMany('/w/0', [entry(100)])
    const repos = Object.keys(useActivityStore.getState().byRepo)
    expect(repos).toHaveLength(ACTIVITY_REPO_LIMIT)
    expect(repos).toContain('/w/0')
    expect(repos).not.toContain('/w/4')
  })
})
