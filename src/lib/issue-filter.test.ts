import { describe, expect, it } from 'vitest'
import type { Issue } from '@/lib/bindings'
import {
  filterIssues,
  isEmptySelection,
  matchesFilters,
  priorityNumber,
  type IssueFilterSelection,
} from './issue-filter'

const issue = (
  overrides: Omit<Partial<Issue>, 'priority'> & { priority?: number }
): Issue =>
  ({
    id: 'c-1',
    title: 't',
    status: 'open',
    priority: 2,
    issue_type: 'task',
    ...overrides,
  }) as unknown as Issue

const none: IssueFilterSelection = {
  status: [],
  priority: [],
  type: [],
  labels: [],
  assignees: [],
}

describe('priorityNumber', () => {
  it('accepts the store, wire and plain string shapes', () => {
    expect(priorityNumber('P3')).toBe(3)
    expect(priorityNumber(1)).toBe(1)
    expect(priorityNumber('4')).toBe(4)
    expect(Number.isNaN(priorityNumber('xyz'))).toBe(true)
  })
})

describe('filterIssues', () => {
  const issues = [
    issue({ id: 'a', status: 'open', priority: 0, assignee: 'alice' }),
    issue({ id: 'b', status: 'closed', priority: 1, issue_type: 'bug' }),
    issue({
      id: 'c',
      status: 'in_progress',
      priority: 1,
      labels: [
        { name: 'ui', color: null },
        { name: 'urgent', color: null },
      ],
      assignee: 'bob',
    }),
    issue({ id: 'd', labels: [{ name: 'ui', color: null }] }),
  ]
  const ids = (sel: Partial<IssueFilterSelection>) =>
    filterIssues(issues, { ...none, ...sel }).map(i => i.id)

  it('returns the same array when nothing is selected', () => {
    expect(isEmptySelection(none)).toBe(true)
    expect(filterIssues(issues, none)).toBe(issues)
  })

  it('ORs values within status, priority, type and assignee', () => {
    expect(ids({ status: ['open', 'closed'] })).toEqual(['a', 'b', 'd'])
    expect(ids({ priority: ['P0', 'P1'] })).toEqual(['a', 'b', 'c'])
    expect(ids({ type: ['bug', 'epic'] })).toEqual(['b'])
    expect(ids({ assignees: ['alice', 'bob'] })).toEqual(['a', 'c'])
  })

  it('requires every selected label (bd --label semantics)', () => {
    expect(ids({ labels: ['ui'] })).toEqual(['c', 'd'])
    expect(ids({ labels: ['ui', 'urgent'] })).toEqual(['c'])
  })

  it('never matches unassigned issues against an assignee filter', () => {
    expect(
      matchesFilters(issues[1] as Issue, { ...none, assignees: ['x'] })
    ).toBe(false)
  })

  it('ANDs the dimensions', () => {
    expect(ids({ priority: ['P1'], status: ['in_progress'] })).toEqual(['c'])
    expect(
      ids({ priority: ['P1'], labels: ['urgent'], type: ['bug'] })
    ).toEqual([])
  })
})

describe('schedule filter', () => {
  const now = Date.parse('2026-12-20T12:00:00Z')
  const issues = [
    issue({ id: 'late', due_at: '2026-12-19T00:00:00Z' }),
    issue({ id: 'later', due_at: '2027-02-01T00:00:00Z' }),
    issue({ id: 'none' }),
  ]

  it('narrows to the selected schedule states at `now`', () => {
    const sel = { ...none, schedule: ['overdue' as const], now }
    expect(isEmptySelection(sel)).toBe(false)
    expect(filterIssues(issues, sel).map(i => i.id)).toEqual(['late'])
  })

  it('evaluates at the current time without `now`', () => {
    const sel = { ...none, schedule: ['overdue' as const] }
    expect(matchesFilters(issues[0] as Issue, sel)).toBe(true)
    expect(matchesFilters(issues[2] as Issue, sel)).toBe(false)
  })

  it('ignores an empty schedule selection', () => {
    expect(isEmptySelection({ ...none, schedule: [] })).toBe(true)
  })
})
