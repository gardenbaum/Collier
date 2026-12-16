import { describe, it, expect } from 'vitest'
import type { Issue } from '@/lib/bindings'
import { buildBoard, neighbourStatus } from './board'

function issue(id: string, overrides: Partial<Issue> = {}): Issue {
  return {
    id,
    title: id,
    status: 'open',
    priority: 2 as unknown as Issue['priority'],
    issue_type: 'task',
    created_at: '2026-12-01T00:00:00Z',
    ...overrides,
  }
}

const STATUSES = ['open', 'in_progress', 'closed']

describe('buildBoard', () => {
  it('puts issues in their status column, highest priority first', () => {
    const [lane] = buildBoard(
      [
        issue('c-2'),
        issue('c-1', { priority: 0 as unknown as Issue['priority'] }),
        issue('c-3', { status: 'closed' }),
      ],
      STATUSES,
      'none'
    )
    expect(lane?.columns.map(c => [c.status, c.issues.map(i => i.id)])).toEqual(
      [
        ['open', ['c-1', 'c-2']],
        ['in_progress', []],
        ['closed', ['c-3']],
      ]
    )
  })

  it('adds a column for a status the catalog lacks', () => {
    const [lane] = buildBoard(
      [issue('c-1', { status: 'review' })],
      STATUSES,
      'none'
    )
    expect(lane?.columns.map(c => c.status)).toEqual([...STATUSES, 'review'])
  })

  it('splits lanes by assignee with the unassigned lane last', () => {
    const lanes = buildBoard(
      [
        issue('c-1', { assignee: 'zoe' }),
        issue('c-2'),
        issue('c-3', { assignee: 'amy' }),
      ],
      STATUSES,
      'assignee'
    )
    expect(lanes.map(l => [l.key, l.count])).toEqual([
      ['amy', 1],
      ['zoe', 1],
      ['', 1],
    ])
  })

  it('splits lanes by parent and keeps one empty lane without issues', () => {
    expect(
      buildBoard(
        [issue('c-1', { parent: 'e-1' }), issue('c-2')],
        STATUSES,
        'parent'
      ).map(l => l.key)
    ).toEqual(['e-1', ''])
    expect(buildBoard([], STATUSES, 'assignee')).toHaveLength(1)
  })
})

describe('neighbourStatus', () => {
  const [lane] = buildBoard([], STATUSES, 'none')
  it('steps left and right and stops at the edges', () => {
    const columns = lane?.columns ?? []
    expect(neighbourStatus(columns, 'open', 1)).toBe('in_progress')
    expect(neighbourStatus(columns, 'in_progress', -1)).toBe('open')
    expect(neighbourStatus(columns, 'open', -1)).toBeNull()
    expect(neighbourStatus(columns, 'closed', 1)).toBeNull()
  })
})
