import { describe, expect, it } from 'vitest'
import type { Issue } from '@/lib/bindings'
import { assigneeFacets, labelFacets } from './issue-facets'

const issue = (overrides: Partial<Issue>): Issue =>
  ({
    id: 'c-1',
    title: 't',
    status: 'open',
    priority: 2,
    issue_type: 'task',
    ...overrides,
  }) as unknown as Issue

describe('issue facets', () => {
  const issues = [
    issue({ id: 'a', labels: [{ name: 'ui', color: null }], assignee: 'bob' }),
    issue({
      id: 'b',
      status: 'closed',
      labels: [
        { name: 'ui', color: null },
        { name: 'api', color: null },
      ],
      assignee: 'alice',
    }),
    issue({ id: 'c', assignee: '' }),
    issue({ id: 'd', assignee: 'bob' }),
  ]

  it('counts labels over every issue, sorted by name', () => {
    expect(labelFacets(issues)).toEqual([
      { label: 'api', count: 1 },
      { label: 'ui', count: 2 },
    ])
  })

  it('counts assignees, skipping unassigned issues', () => {
    expect(assigneeFacets(issues)).toEqual([
      { assignee: 'alice', count: 1 },
      { assignee: 'bob', count: 2 },
    ])
  })

  it('is empty for an empty dataset', () => {
    expect(labelFacets([])).toEqual([])
    expect(assigneeFacets([])).toEqual([])
  })
})
