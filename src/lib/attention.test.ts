import { describe, expect, it } from 'vitest'
import type { GateEntry, Issue } from '@/lib/bindings'
import type { SyncRunRecord } from '@/store/sync-store'
import { collectAttention, syncNeedsAttention } from './attention'

const NOW = Date.parse('2026-12-16T12:00:00Z')
const daysAgo = (n: number) => new Date(NOW - n * 86_400_000).toISOString()

const issue = (overrides: Partial<Issue>): Issue =>
  ({
    id: 'c-1',
    title: 't',
    status: 'open',
    priority: 2,
    issue_type: 'task',
    created_at: daysAgo(100),
    ...overrides,
  }) as unknown as Issue

const record = (outcome: SyncRunRecord['outcome']): SyncRunRecord => ({
  action: 'sync',
  remote: 'origin',
  outcome,
  message: '',
  at: NOW,
})

describe('attention', () => {
  it('flags only failed or conflicting sync runs', () => {
    expect(syncNeedsAttention(undefined)).toBe(false)
    expect(syncNeedsAttention(record('ok'))).toBe(false)
    expect(syncNeedsAttention(record('busy'))).toBe(false)
    expect(syncNeedsAttention(record('error'))).toBe(true)
  })

  it('collects sync, open gates, long-blocked issues and orphaned claims in that order', () => {
    const gates: GateEntry[] = [
      {
        issue: issue({
          id: 'g-open',
          issue_type: 'gate' as Issue['issue_type'],
        }),
        isClosed: false,
      },
      {
        issue: issue({
          id: 'g-done',
          issue_type: 'gate' as Issue['issue_type'],
        }),
        isClosed: true,
      },
    ]
    const issues = [
      issue({ id: 'b-new', status: 'blocked', updated_at: daysAgo(2) }),
      issue({ id: 'b-8', status: 'blocked', updated_at: daysAgo(8) }),
      issue({ id: 'b-30', status: 'blocked', updated_at: daysAgo(30) }),
      issue({ id: 'w-20', status: 'in_progress', updated_at: daysAgo(20) }),
      issue({ id: 'w-2', status: 'in_progress', updated_at: daysAgo(2) }),
      issue({
        id: 'w-fresh',
        status: 'in_progress',
        updated_at: new Date(NOW - 3 * 3_600_000).toISOString(),
      }),
      issue({ id: 'open-old', status: 'open', updated_at: daysAgo(90) }),
      issue({ id: 'no-date', status: 'blocked', created_at: 'nope' }),
    ]
    const items = collectAttention({
      issues,
      gates,
      sync: record('error'),
      now: NOW,
      orphanHours: 24,
    })
    expect(
      items.map(i => (i.kind === 'sync' ? 'sync' : `${i.kind}:${i.issue.id}`))
    ).toEqual([
      'sync',
      'gate:g-open',
      'blocked:b-30',
      'blocked:b-8',
      'orphaned:w-20',
      'orphaned:w-2',
    ])
    expect(items.at(-1)).toMatchObject({ kind: 'orphaned', hours: 48 })
  })

  it('is empty when nothing waits', () => {
    expect(
      collectAttention({
        issues: [],
        gates: [],
        sync: record('ok'),
        now: NOW,
        orphanHours: 24,
      })
    ).toEqual([])
  })
})
