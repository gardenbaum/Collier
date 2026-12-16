import { describe, expect, it } from 'vitest'
import type { Issue } from '@/lib/bindings'
import { workspaceCounts } from './workspace-counts'

const issue = (status: string): Issue => ({ status }) as unknown as Issue

describe('workspaceCounts', () => {
  it('counts every non-closed status, custom ones only in active', () => {
    expect(
      workspaceCounts([
        issue('open'),
        issue('open'),
        issue('in_progress'),
        issue('blocked'),
        issue('review'),
        issue('closed'),
      ])
    ).toEqual({ open: 2, inProgress: 1, blocked: 1, active: 5 })
  })
})
