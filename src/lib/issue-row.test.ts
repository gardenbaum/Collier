import { describe, expect, it } from 'vitest'
import type { Issue } from '@/lib/bindings'
import { issueRow } from '@/test/issue-rows'
import { sameIssueRow, toIssueRow } from './issue-row'

const detail: Issue = {
  id: 'c-1',
  title: 'Login',
  status: 'in_progress',
  priority: 1,
  issue_type: 'bug',
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-02T00:00:00Z',
  closed_at: null,
  description: 'Long text',
  owner: 'ada@example.com',
  assignee: 'ada',
  labels: [{ name: 'ui', color: null }],
  dependencies: [{ dependency_id: 'c-2', dependency_type: 'blocks' }],
  dependents: [{ dependency_id: 'c-3', dependency_type: 'blocks' }],
  dependency_count: 1,
  dependent_count: 1,
  comment_count: 4,
  parent: 'c-0',
  acceptance_criteria: 'Works',
  notes: 'Notes',
  design: 'Design',
  external_ref: 'gh-9',
  due_at: '2026-12-24T00:00:00Z',
  defer_until: '2026-12-10T00:00:00Z',
  lease_expires_at: '2026-12-03T00:00:00Z',
  heartbeat_at: '2026-12-02T12:00:00Z',
}

describe('toIssueRow', () => {
  it('copies every row field and none of the detail-only ones', () => {
    expect(toIssueRow(detail)).toEqual({
      id: 'c-1',
      title: 'Login',
      status: 'in_progress',
      priority: 1,
      issue_type: 'bug',
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-02T00:00:00Z',
      closed_at: null,
      owner: 'ada@example.com',
      assignee: 'ada',
      labels: [{ name: 'ui', color: null }],
      dependency_count: 1,
      dependent_count: 1,
      comment_count: 4,
      parent: 'c-0',
      external_ref: 'gh-9',
      due_at: '2026-12-24T00:00:00Z',
      defer_until: '2026-12-10T00:00:00Z',
      lease_expires_at: '2026-12-03T00:00:00Z',
      heartbeat_at: '2026-12-02T12:00:00Z',
    })
  })

  it('fills what a row always has when the detail lacks it', () => {
    // `bd close` and friends answer a bare issue.
    const row = toIssueRow({
      id: 'c-2',
      title: 'Bare',
      status: 'closed',
      priority: 2,
      issue_type: 'task',
      created_at: '2026-12-01T00:00:00Z',
    })
    expect(row).toEqual({
      id: 'c-2',
      title: 'Bare',
      status: 'closed',
      priority: 2,
      issue_type: 'task',
      created_at: '2026-12-01T00:00:00Z',
      updated_at: null,
      closed_at: null,
      owner: null,
      assignee: null,
      labels: [],
      dependency_count: 0,
      dependent_count: 0,
      comment_count: 0,
      parent: null,
      external_ref: null,
      due_at: null,
      defer_until: null,
      lease_expires_at: null,
      heartbeat_at: null,
    })
  })

  it('carries no key a row does not have', () => {
    const extra = { ...detail, somethingNew: 'x' }
    const keys = Object.keys(toIssueRow(extra))
    for (const key of [
      'description',
      'acceptance_criteria',
      'notes',
      'design',
      'dependencies',
      'dependents',
      'somethingNew',
    ]) {
      expect(keys).not.toContain(key)
    }
  })
})

describe('sameIssueRow', () => {
  const base = issueRow({
    id: 'a',
    labels: [{ name: 'ui', color: '#fff' }, { name: 'docs' }],
  })

  it('accepts the same object and an equal copy', () => {
    expect(sameIssueRow(base, base)).toBe(true)
    expect(
      sameIssueRow(base, { ...base, labels: base.labels.map(l => ({ ...l })) })
    ).toBe(true)
  })

  it('treats a missing and a null label colour alike', () => {
    const other = {
      ...base,
      labels: [
        { name: 'ui', color: '#fff' },
        { name: 'docs', color: null },
      ],
    }
    expect(sameIssueRow(base, other)).toBe(true)
  })

  it.each([
    ['title', { title: 'other' }],
    ['status', { status: 'closed' }],
    ['priority', { priority: 0 as const }],
    ['updated_at', { updated_at: '2030-01-01T00:00:00Z' }],
    ['assignee', { assignee: 'zed' }],
    ['dependency_count', { dependency_count: 9 }],
    ['comment_count', { comment_count: 9 }],
    ['heartbeat_at', { heartbeat_at: '2030-01-01T00:00:00Z' }],
    ['fewer labels', { labels: [{ name: 'ui', color: '#fff' }] }],
    [
      'another label',
      { labels: [{ name: 'ui', color: '#fff' }, { name: 'api' }] },
    ],
    [
      'another colour',
      { labels: [{ name: 'ui', color: '#000' }, { name: 'docs' }] },
    ],
  ])('sees a change of %s', (_name, change) => {
    expect(sameIssueRow(base, { ...base, ...change })).toBe(false)
  })
})
