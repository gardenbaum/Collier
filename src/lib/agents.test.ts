import { describe, expect, it } from 'vitest'
import type { Issue } from '@/lib/bindings'
import {
  buildAgentOverview,
  hoursSinceTouched,
  isOrphaned,
  touchedAt,
} from './agents'

const NOW = Date.parse('2026-12-16T12:00:00Z')
const hoursAgo = (n: number) => new Date(NOW - n * 3_600_000).toISOString()

const issue = (overrides: Partial<Issue>): Issue =>
  ({
    id: 'c-1',
    title: 't',
    status: 'open',
    priority: 2,
    issue_type: 'task',
    created_at: hoursAgo(500),
    ...overrides,
  }) as unknown as Issue

describe('agents', () => {
  it('reads the last write, falling back to creation', () => {
    expect(touchedAt(issue({ updated_at: hoursAgo(1) }))).toBe(NOW - 3_600_000)
    expect(hoursSinceTouched(issue({}), NOW)).toBe(500)
    expect(hoursSinceTouched(issue({ created_at: 'nope' }), NOW)).toBeNull()
  })

  it('calls a claim orphaned only when in progress past the threshold', () => {
    const working = (h: number) =>
      issue({ status: 'in_progress', updated_at: hoursAgo(h) })
    expect(isOrphaned(working(24), NOW, 24)).toBe(true)
    expect(isOrphaned(working(23), NOW, 24)).toBe(false)
    expect(isOrphaned(working(5), NOW, 4)).toBe(true)
    expect(isOrphaned(issue({ updated_at: hoursAgo(99) }), NOW, 24)).toBe(false)
    expect(
      isOrphaned(issue({ status: 'in_progress', created_at: 'x' }), NOW, 24)
    ).toBe(false)
  })

  it('summarises work per assignee, orphaned first', () => {
    const issues = [
      issue({
        id: 'a-1',
        status: 'in_progress',
        assignee: 'alice',
        updated_at: hoursAgo(2),
      }),
      issue({
        id: 'b-1',
        status: 'in_progress',
        assignee: 'bot',
        updated_at: hoursAgo(1),
      }),
      issue({
        id: 'b-2',
        status: 'in_progress',
        assignee: 'bot',
        updated_at: hoursAgo(30),
      }),
      issue({ id: 'u-1', status: 'in_progress', updated_at: hoursAgo(3) }),
      issue({ id: 'done', status: 'closed', assignee: 'carol' }),
    ]
    const { agents } = buildAgentOverview({
      issues,
      ready: [],
      now: NOW,
      orphanHours: 24,
    })
    expect(agents.map(a => a.assignee)).toEqual(['bot', 'alice', ''])
    const bot = agents[0]
    expect(bot?.orphanedCount).toBe(1)
    expect(bot?.inProgress.map(w => w.issue.id)).toEqual(['b-2', 'b-1'])
    expect(bot?.lastChange).toBe(NOW - 3_600_000)
  })

  it('lists assigned ready work as next and the rest by epic', () => {
    const issues = [issue({ id: 'e-1', title: 'Epic one', issue_type: 'epic' })]
    const ready = [
      issue({ id: 'n-2', assignee: 'alice', priority: 3 as never }),
      issue({ id: 'n-1', assignee: 'alice', priority: 1 as never }),
      issue({ id: 'n-3', assignee: 'alice' }),
      issue({ id: 'n-4', assignee: 'alice' }),
      issue({ id: 'p-1', parent: 'e-1' }),
      issue({ id: 'p-2', parent: 'e-1', priority: 0 as never }),
      issue({ id: 'p-3', parent: 'e-9' }),
      issue({ id: 'p-4' }),
      issue({ id: 'skip-epic', issue_type: 'epic' }),
      issue({ id: 'skip-gate', issue_type: 'gate' as Issue['issue_type'] }),
      issue({ id: 'skip-busy', status: 'in_progress' }),
    ]
    const { agents, parallel } = buildAgentOverview({
      issues,
      ready,
      now: NOW,
      orphanHours: 24,
    })
    expect(agents).toHaveLength(1)
    expect(agents[0]?.next.map(i => i.id)).toEqual(['n-1', 'n-3', 'n-4'])
    expect(agents[0]?.inProgress).toEqual([])
    expect(
      parallel.map(g => [g.epic, g.title, g.issues.map(i => i.id)])
    ).toEqual([
      ['e-1', 'Epic one', ['p-2', 'p-1']],
      ['e-9', null, ['p-3']],
      ['', null, ['p-4']],
    ])
  })

  it('keeps a stable order for undated work and equal groups', () => {
    const undated = (id: string) =>
      issue({ id, status: 'in_progress', assignee: 'x', created_at: 'nope' })
    const { agents, parallel } = buildAgentOverview({
      issues: [
        undated('u-2'),
        undated('u-1'),
        issue({ id: 'y-1', status: 'in_progress', assignee: ' y ' }),
      ],
      ready: [
        issue({ id: 'r-2', parent: 'e-b' }),
        issue({ id: 'r-1', parent: 'e-a' }),
      ],
      now: NOW,
      orphanHours: 24,
    })
    expect(agents.map(a => a.assignee)).toEqual(['y', 'x'])
    expect(agents[1]?.inProgress.map(w => w.issue.id)).toEqual(['u-1', 'u-2'])
    expect(agents[1]?.lastChange).toBeNull()
    expect(parallel.map(g => g.epic)).toEqual(['e-a', 'e-b'])
  })

  it('is empty without work', () => {
    expect(
      buildAgentOverview({ issues: [], ready: [], now: NOW, orphanHours: 24 })
    ).toEqual({ agents: [], parallel: [] })
  })
})
