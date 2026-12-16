import { describe, it, expect, beforeEach } from 'vitest'
import { ACTIVITY_LIMIT, useActivityStore } from './activity-store'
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
    const { record } = useActivityStore.getState()
    for (let n = 0; n < ACTIVITY_LIMIT + 5; n++) record('/a', entry(n))
    record('/b', entry(1))

    const a = useActivityStore.getState().byRepo['/a'] ?? []
    expect(a).toHaveLength(ACTIVITY_LIMIT)
    expect(a[0]?.at).toBe(ACTIVITY_LIMIT + 4)
    expect(useActivityStore.getState().byRepo['/b']).toHaveLength(1)
  })

  it('clears one workspace only', () => {
    const { record, clear } = useActivityStore.getState()
    record('/a', entry(1))
    record('/b', entry(2))
    clear('/a')
    expect(useActivityStore.getState().byRepo['/a']).toEqual([])
    expect(useActivityStore.getState().byRepo['/b']).toHaveLength(1)
  })
})
