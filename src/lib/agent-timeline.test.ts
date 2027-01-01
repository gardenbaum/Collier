import { describe, expect, it } from 'vitest'
import type { AuditEntry, IssueRow, JournalEntry } from '@/lib/bindings'
import {
  buildTimeline,
  MAX_POINTS,
  position,
  TIMELINE_WINDOWS,
} from './agent-timeline'

const NOW = Date.parse('2027-01-01T12:00:00Z')
const HOUR = 3_600_000
const iso = (hoursAgo: number) => new Date(NOW - hoursAgo * HOUR).toISOString()

const row = (over: Partial<IssueRow>): IssueRow =>
  ({
    id: 'ws-1',
    title: 'Fix login',
    status: 'open',
    priority: 2,
    issue_type: 'task',
    created_at: iso(48),
    labels: [],
    dependency_count: 0,
    dependent_count: 0,
    comment_count: 0,
    ...over,
  }) as IssueRow

let nextId = 0
const journal = (over: Partial<JournalEntry>): JournalEntry => ({
  seq: (nextId += 1),
  at: iso(1),
  op: 'update',
  issueId: 'ws-1',
  title: 'Fix login',
  actor: 'ada',
  ...over,
})

const audit = (over: Partial<AuditEntry>): AuditEntry => ({
  id: `int-${(nextId += 1)}`,
  kind: 'field_change',
  createdAt: iso(1),
  actor: 'bob',
  issueId: 'ws-1',
  ...over,
})

const build = (input: {
  rows?: IssueRow[]
  journal?: JournalEntry[]
  audit?: AuditEntry[]
  windowMs?: number
}) =>
  buildTimeline({
    rows: input.rows ?? [],
    journal: input.journal ?? [],
    audit: input.audit ?? [],
    now: NOW,
    windowMs: input.windowMs ?? TIMELINE_WINDOWS['8h'],
  })

describe('buildTimeline', () => {
  it('takes closes and heartbeats from the snapshot', () => {
    const lanes = build({
      rows: [
        row({ id: 'ws-1', assignee: 'ada', closed_at: iso(2) }),
        row({ id: 'ws-2', assignee: 'bob', heartbeat_at: iso(0.5) }),
        row({ id: 'ws-3', closed_at: iso(1) }),
      ],
    })
    expect(lanes.map(l => l.actor)).toEqual(['bob', 'ada'])
    expect(lanes[1]?.points).toEqual([
      {
        at: NOW - 2 * HOUR,
        kind: 'close',
        issueId: 'ws-1',
        detail: 'Fix login',
      },
    ])
    expect(lanes[0]?.points[0]?.kind).toBe('heartbeat')
  })

  it('maps journal operations and audit kinds', () => {
    const lanes = build({
      journal: [
        journal({ op: 'claim', at: iso(5) }),
        journal({ op: 'comment', at: iso(4) }),
        journal({ op: 'label_add', at: iso(3) }),
        journal({ op: 'close', at: iso(2) }),
      ],
      audit: [
        audit({ field: 'status', newValue: 'in_progress', createdAt: iso(6) }),
        audit({ field: 'status', newValue: 'closed', createdAt: iso(5) }),
        audit({ field: 'priority', newValue: '1', createdAt: iso(4) }),
        audit({ kind: 'claimed', createdAt: iso(3.5) }),
        audit({
          kind: 'tool_call',
          toolName: 'cargo test',
          exitCode: 0,
          createdAt: iso(3),
        }),
        audit({
          kind: 'tool_call',
          toolName: 'cargo test',
          exitCode: 101,
          createdAt: iso(2),
        }),
        audit({
          kind: 'llm_call',
          model: 'claude',
          issueId: null,
          createdAt: iso(1),
        }),
      ],
    })
    const kinds = (actor: string) =>
      lanes.find(l => l.actor === actor)?.points.map(p => p.kind)
    expect(kinds('ada')).toEqual(['claim', 'comment', 'change', 'close'])
    expect(kinds('bob')).toEqual([
      'claim',
      'close',
      'change',
      'claim',
      'tool',
      'failure',
      'tool',
    ])
    const last = lanes.find(l => l.actor === 'bob')?.points.at(-1)
    expect(last).toMatchObject({ issueId: null, detail: 'claude' })
  })

  it('shows the same event from two sources once', () => {
    const lanes = build({
      rows: [row({ assignee: 'ada', closed_at: iso(1) })],
      journal: [journal({ op: 'close', at: iso(1) })],
    })
    expect(lanes[0]?.points).toHaveLength(1)
  })

  it('keeps distinct entries of one source within the same minute', () => {
    const at = iso(1)
    const lanes = build({
      audit: [
        audit({ id: 'a', kind: 'tool_call', toolName: 'build', createdAt: at }),
        audit({ id: 'b', kind: 'tool_call', toolName: 'test', createdAt: at }),
        audit({ id: 'c', kind: 'llm_call', model: 'm', createdAt: at }),
      ],
      journal: [journal({ seq: 1, at }), journal({ seq: 2, at })],
    })
    const details = lanes.flatMap(l => l.points.map(p => p.detail))
    expect(details).toEqual(
      expect.arrayContaining(['build', 'test', 'm', 'Fix login', 'Fix login'])
    )
    expect(details).toHaveLength(5)
  })

  it('leaves out points outside the window (a little after now counts), without actor or time', () => {
    const lanes = build({
      windowMs: TIMELINE_WINDOWS['1h'],
      journal: [
        journal({ at: iso(2) }),
        journal({ at: iso(-1) }),
        journal({ at: iso(-0.01), op: 'close' }),
        journal({ actor: '' }),
        journal({ at: 'not a time' }),
      ],
      audit: [audit({ actor: null })],
    })
    expect(lanes.map(l => l.points.map(p => p.kind))).toEqual([['close']])
  })

  it('keeps the newest points of a busy lane and counts the rest', () => {
    const many = Array.from({ length: MAX_POINTS + 5 }, (_, i) =>
      journal({ seq: i, at: new Date(NOW - (i + 1) * 61_000).toISOString() })
    )
    const [lane] = build({ journal: many })
    expect(lane?.points).toHaveLength(MAX_POINTS)
    expect(lane?.hidden).toBe(5)
    expect(lane?.points.at(-1)?.at).toBe(NOW - 61_000)
  })

  it('orders lanes by their last point, then by name', () => {
    const lanes = build({
      journal: [
        journal({ actor: 'cy', at: iso(1) }),
        journal({ actor: 'ab', at: iso(1) }),
        journal({ actor: 'zed', at: iso(0.1) }),
      ],
    })
    expect(lanes.map(l => l.actor)).toEqual(['zed', 'ab', 'cy'])
  })
})

describe('position', () => {
  it('places times from the left edge to now', () => {
    expect(position(NOW, NOW, HOUR)).toBe(100)
    expect(position(NOW - HOUR / 2, NOW, HOUR)).toBe(50)
    expect(position(NOW - 2 * HOUR, NOW, HOUR)).toBe(0)
    expect(position(NOW + HOUR, NOW, HOUR)).toBe(100)
  })
})
