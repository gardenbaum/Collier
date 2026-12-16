import { beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_ORPHAN_HOURS, useAgentPrefsStore } from './agent-prefs-store'

beforeEach(() => useAgentPrefsStore.setState({ orphanHours: 24 }))

describe('agent-prefs-store', () => {
  it('stores whole positive hours and falls back to the default', () => {
    const { setOrphanHours } = useAgentPrefsStore.getState()
    setOrphanHours(8.4)
    expect(useAgentPrefsStore.getState().orphanHours).toBe(8)
    setOrphanHours(0)
    expect(useAgentPrefsStore.getState().orphanHours).toBe(DEFAULT_ORPHAN_HOURS)
    setOrphanHours(Number.NaN)
    expect(useAgentPrefsStore.getState().orphanHours).toBe(DEFAULT_ORPHAN_HOURS)
  })
})
