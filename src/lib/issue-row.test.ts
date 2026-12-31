import { describe, expect, it } from 'vitest'
import { issueRow } from '@/test/issue-rows'
import { sameIssueRow } from './issue-row'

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
