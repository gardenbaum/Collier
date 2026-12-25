import { describe, it, expect } from 'vitest'
import type { IssueRow } from '@/lib/tauri-bindings'
import { searchIssues } from './palette-issue-search'

const row = (id: string, title: string, status = 'open') =>
  ({ id, title, status }) as IssueRow

const rows = [
  row('c-10', 'Fix the login flow'),
  row('c-1', 'Login button is grey', 'closed'),
  row('c-2', 'Add login telemetry'),
  row('c-11', 'Unrelated'),
  row('x-1', 'Something about c-1'),
]

describe('searchIssues', () => {
  it('needs two characters', () => {
    expect(searchIssues(rows, 'c')).toEqual([])
    expect(searchIssues(rows, '  ')).toEqual([])
  })

  it('ranks exact id, id prefix, id contains, title prefix, title contains', () => {
    expect(searchIssues(rows, 'C-1').map(r => r.id)).toEqual([
      'c-1',
      'c-10',
      'c-11',
      'x-1',
    ])
    expect(searchIssues(rows, 'login').map(r => r.id)).toEqual([
      'c-1',
      'c-10',
      'c-2',
    ])
  })

  it('puts open issues before closed ones within a rank', () => {
    const tied = [row('a-1', 'login old', 'closed'), row('a-2', 'login new')]
    expect(searchIssues(tied, 'login').map(r => r.id)).toEqual(['a-2', 'a-1'])
  })

  it('caps the results', () => {
    const many = Array.from({ length: 20 }, (_, i) => row(`m-${i}`, 'match'))
    expect(searchIssues(many, 'match')).toHaveLength(8)
    expect(searchIssues(many, 'match', 3)).toHaveLength(3)
  })
})
