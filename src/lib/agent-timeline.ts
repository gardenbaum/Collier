/**
 * Agent timeline (wave 2027 C8): who did what, when, as points on one
 * lane per actor. Three sources, all optional:
 *
 * - the issue snapshot: closes (`closed_at` with an assignee) and
 *   heartbeats (`heartbeat_at`), always there;
 * - bd's events journal: claims, closes, comments and other changes
 *   with their actor (opt-in per workspace);
 * - bd's audit log: status changes, tool and model calls that agents
 *   record (opt-in per workspace).
 *
 * The same event from two sources (a close in the snapshot and in the
 * journal) shows once: a point with the same actor, kind and issue
 * within a minute as a point from another source is that point. Within
 * one source every entry stays its own point (two tool calls in the
 * same minute are two points).
 */
import type { AuditEntry, IssueRow, JournalEntry } from '@/lib/bindings'

export type TimelineKind =
  'claim' | 'close' | 'comment' | 'change' | 'heartbeat' | 'tool' | 'failure'

export interface TimelinePoint {
  at: number
  kind: TimelineKind
  issueId: string | null
  /** Issue title, tool name or model, whichever fits. */
  detail: string | null
}

export interface TimelineLane {
  actor: string
  /** Oldest first. */
  points: TimelinePoint[]
  /** Points left out because the lane had more than the cap. */
  hidden: number
}

export const TIMELINE_WINDOWS = {
  '1h': 3_600_000,
  '8h': 8 * 3_600_000,
  '24h': 24 * 3_600_000,
  '7d': 7 * 24 * 3_600_000,
} as const
export type TimelineWindow = keyof typeof TIMELINE_WINDOWS

/** A change this far after `now` still counts: the clock ticks only
 * every half minute, and an agent's clock may run a little ahead. */
export const FUTURE_SLACK_MS = 2 * 60_000

/** Points per lane; older ones are counted, not drawn. */
export const MAX_POINTS = 200

export interface TimelineInput {
  rows: readonly IssueRow[]
  journal: readonly JournalEntry[]
  audit: readonly AuditEntry[]
  now: number
  windowMs: number
}

function journalKind(op: string): TimelineKind {
  if (op === 'claim') return 'claim'
  if (op === 'close') return 'close'
  if (op === 'comment') return 'comment'
  return 'change'
}

function auditKind(entry: AuditEntry): TimelineKind {
  if (entry.kind === 'tool_call')
    return entry.exitCode != null && entry.exitCode !== 0 ? 'failure' : 'tool'
  if (entry.kind === 'llm_call') return 'tool'
  if (entry.kind === 'claimed') return 'claim'
  if (entry.field === 'status') {
    if (entry.newValue === 'in_progress') return 'claim'
    if (entry.newValue === 'closed') return 'close'
  }
  return 'change'
}

export function buildTimeline(input: TimelineInput): TimelineLane[] {
  const start = input.now - input.windowMs
  const titles = new Map(input.rows.map(row => [row.id, row.title]))
  const lanes = new Map<string, Map<string, TimelinePoint>>()
  /** Which sources gave a point for a cross-source key. */
  const sources = new Map<string, Set<string>>()

  const add = (
    source: string,
    uid: string,
    actor: string | null | undefined,
    time: string | null | undefined,
    kind: TimelineKind,
    issueId: string | null | undefined,
    detail: string | null | undefined
  ) => {
    if (!actor || !time) return
    const at = Date.parse(time)
    if (!Number.isFinite(at) || at < start || at > input.now + FUTURE_SLACK_MS)
      return
    const id = issueId || null
    const same = `${actor}|${kind}|${id ?? ''}|${Math.floor(at / 60_000)}`
    const from = sources.get(same)
    if (from && [...from].some(other => other !== source)) return
    if (from) from.add(source)
    else sources.set(same, new Set([source]))
    let lane = lanes.get(actor)
    if (!lane) {
      lane = new Map()
      lanes.set(actor, lane)
    }
    lane.set(`${source}|${uid}`, {
      at,
      kind,
      issueId: id,
      detail: detail || (id ? (titles.get(id) ?? null) : null),
    })
  }

  for (const entry of input.journal)
    add(
      'journal',
      String(entry.seq),
      entry.actor,
      entry.at,
      journalKind(entry.op),
      entry.issueId,
      entry.title
    )
  for (const entry of input.audit)
    add(
      'audit',
      entry.id,
      entry.actor,
      entry.createdAt,
      auditKind(entry),
      entry.issueId,
      entry.toolName ?? entry.model
    )
  for (const row of input.rows) {
    if (row.closed_at)
      add(
        'rows',
        `close|${row.id}`,
        row.assignee,
        row.closed_at,
        'close',
        row.id,
        null
      )
    if (row.heartbeat_at)
      add(
        'rows',
        `heartbeat|${row.id}`,
        row.assignee,
        row.heartbeat_at,
        'heartbeat',
        row.id,
        null
      )
  }

  const result: TimelineLane[] = []
  for (const [actor, points] of lanes) {
    const sorted = [...points.values()].sort((a, b) => a.at - b.at)
    const hidden = Math.max(0, sorted.length - MAX_POINTS)
    result.push({ actor, points: sorted.slice(hidden), hidden })
  }
  const last = (lane: TimelineLane) => lane.points.at(-1)?.at ?? 0
  return result.sort(
    (a, b) => last(b) - last(a) || a.actor.localeCompare(b.actor)
  )
}

/** Position of a time in the window, 0–100 (percent from the left). */
export function position(at: number, now: number, windowMs: number): number {
  return Math.min(100, Math.max(0, 100 - ((now - at) / windowMs) * 100))
}
