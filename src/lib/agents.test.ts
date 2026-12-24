import { describe, expect, it } from 'vitest'
import type { AgentInsights } from '@/lib/bindings'
import type { IssueRow } from '@/lib/tauri-bindings'
import { issueRow } from '@/test/issue-rows'
import { issueLookup, resolveOverview } from './agents'

const issue = (id: string): IssueRow =>
  issueRow({ id, title: `T ${id}`, created_at: '2026-01-01T00:00:00Z' })

describe('agents', () => {
  it('resolves ids in order and skips unknown ones', () => {
    const lookup = issueLookup([issue('a'), issue('b')])
    expect(lookup(['b', 'x', 'a']).map(i => i.id)).toEqual(['b', 'a'])
  })

  it('maps the Rust evaluation onto the dataset', () => {
    const insights: AgentInsights = {
      revision: 3,
      attention: [],
      agents: [
        {
          assignee: 'bot',
          inProgress: [
            { id: 'w-1', hours: 30, orphaned: true, lease: 'expired' },
            { id: 'gone', hours: 1, orphaned: false, lease: 'none' },
          ],
          lastChangeMs: 1000,
          orphanedCount: 1,
          next: ['n-1'],
        },
        { assignee: '', inProgress: [], orphanedCount: 0, next: [] },
      ],
      parallel: [
        { epic: 'e-1', title: 'Epic', ids: ['p-1'] },
        { epic: '', ids: ['p-2'] },
      ],
    }
    const overview = resolveOverview(insights, [
      issue('w-1'),
      issue('n-1'),
      issue('p-1'),
      issue('p-2'),
    ])
    const bot = overview.agents[0]
    expect(
      bot?.inProgress.map(w => [w.issue.id, w.hours, w.orphaned, w.lease])
    ).toEqual([['w-1', 30, true, 'expired']])
    expect(bot?.lastChange).toBe(1000)
    expect(bot?.next.map(i => i.id)).toEqual(['n-1'])
    expect(overview.agents[1]?.lastChange).toBeNull()
    expect(
      overview.parallel.map(g => [g.epic, g.title, g.issues.map(i => i.id)])
    ).toEqual([
      ['e-1', 'Epic', ['p-1']],
      ['', null, ['p-2']],
    ])
  })
})
