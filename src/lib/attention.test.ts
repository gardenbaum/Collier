import { describe, expect, it } from 'vitest'
import type { GateEntry } from '@/lib/bindings'
import type { IssueRow } from '@/lib/tauri-bindings'
import { issueRow } from '@/test/issue-rows'
import type { SyncRunRecord } from '@/store/sync-store'
import { collectAttention, syncNeedsAttention } from './attention'

const issue = (id: string, overrides: Partial<IssueRow> = {}): IssueRow =>
  issueRow({ id, title: 't', created_at: '2026-01-01T00:00:00Z', ...overrides })

const record = (outcome: SyncRunRecord['outcome']): SyncRunRecord => ({
  action: 'sync',
  remote: 'origin',
  outcome,
  message: '',
  at: 0,
})

describe('attention', () => {
  it('flags only failed or conflicting sync runs', () => {
    expect(syncNeedsAttention(undefined)).toBe(false)
    expect(syncNeedsAttention(record('ok'))).toBe(false)
    expect(syncNeedsAttention(record('busy'))).toBe(false)
    expect(syncNeedsAttention(record('error'))).toBe(true)
  })

  it('puts sync and open gates before Rust’s stale issues, in its order', () => {
    const gate = (id: string, isClosed: boolean): GateEntry => ({
      // `bd gate list` sends full issues, not rows.
      issue: {
        id,
        title: 't',
        status: 'open',
        priority: 2,
        issue_type: 'gate',
        created_at: '2026-01-01T00:00:00Z',
      },
      isClosed,
    })
    const items = collectAttention({
      stale: [
        { id: 'b-30', kind: 'blocked', hours: 720, days: 30 },
        { id: 'gone', kind: 'blocked', hours: 200, days: 8 },
        { id: 'w-20', kind: 'orphaned', hours: 480, days: 20 },
      ],
      issues: [issue('b-30'), issue('w-20')],
      gates: [gate('g-open', false), gate('g-done', true)],
      sync: record('error'),
    })
    expect(
      items.map(i => (i.kind === 'sync' ? 'sync' : `${i.kind}:${i.issue.id}`))
    ).toEqual(['sync', 'gate:g-open', 'blocked:b-30', 'orphaned:w-20'])
    expect(items[2]).toMatchObject({ days: 30 })
    expect(items[3]).toMatchObject({ hours: 480 })
  })

  it('keeps Rust’s overdue issues with their days', () => {
    const items = collectAttention({
      stale: [{ id: 'late', kind: 'overdue', hours: 50, days: 2 }],
      issues: [issue('late')],
      gates: [],
      sync: undefined,
    })
    expect(items).toEqual([{ kind: 'overdue', issue: issue('late'), days: 2 }])
  })

  it('is empty when nothing waits', () => {
    expect(
      collectAttention({ stale: [], issues: [], gates: [], sync: record('ok') })
    ).toEqual([])
  })
})
