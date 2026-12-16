import { describe, expect, it } from 'vitest'
import type { Issue } from '@/lib/bindings'
import { beginWrite, isLatestWrite, isOlderThan } from './issue-revisions'

const at = (updated_at: string | null) => ({ updated_at }) as unknown as Issue

describe('issue-revisions', () => {
  it('tracks the newest write per issue and workspace', () => {
    const a = beginWrite('/r', 'c-1')
    const other = beginWrite('/other', 'c-1')
    expect(isLatestWrite('/r', 'c-1', a)).toBe(true)
    const b = beginWrite('/r', 'c-1')
    expect(isLatestWrite('/r', 'c-1', a)).toBe(false)
    expect(isLatestWrite('/r', 'c-1', b)).toBe(true)
    expect(isLatestWrite('/other', 'c-1', other)).toBe(true)
  })

  it('compares bd stamps and treats missing ones as not older', () => {
    expect(
      isOlderThan(at('2026-01-01T00:00:00Z'), at('2026-01-02T00:00:00Z'))
    ).toBe(true)
    expect(
      isOlderThan(at('2026-01-02T00:00:00Z'), at('2026-01-01T00:00:00Z'))
    ).toBe(false)
    expect(isOlderThan(at(null), at('2026-01-01T00:00:00Z'))).toBe(false)
    expect(isOlderThan(at('2026-01-01T00:00:00Z'), at(null))).toBe(false)
  })
})
