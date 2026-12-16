/**
 * «Braucht dich» — what in a workspace waits for the user.
 *
 * Pure derivation over data the app already holds, so the view and
 * the sidebar counter cost no extra bd call beyond the gate list:
 *
 *   - open gates (`bd gate list`): a human decision, a timer or a CI
 *     wait holds a workflow step;
 *   - a failed or conflicting sync with the Dolt remote
 *     (`useSyncStore`);
 *   - issues stuck in `blocked` for `STALE_BLOCKED_DAYS` or more;
 *   - issues `in_progress` without a change for `STALE_ACTIVE_DAYS`.
 *
 * "Since" for issues is `updated_at` (falling back to `created_at`):
 * bd moves it on every write, so a stuck issue is one nobody touched.
 */
import type { GateEntry, Issue } from '@/lib/bindings'
import type { SyncRunRecord } from '@/store/sync-store'

export const STALE_BLOCKED_DAYS = 7
export const STALE_ACTIVE_DAYS = 14

const DAY_MS = 24 * 60 * 60 * 1000

export type AttentionItem =
  | { kind: 'gate'; issue: Issue }
  | { kind: 'sync'; record: SyncRunRecord }
  | { kind: 'blocked'; issue: Issue; days: number }
  | { kind: 'stale'; issue: Issue; days: number }

export interface AttentionInput {
  issues: readonly Issue[]
  gates: readonly GateEntry[]
  sync: SyncRunRecord | undefined
  /** Epoch ms; injected for tests. */
  now: number
}

/** Whole days since the issue's last write, or null without a date. */
export function daysSinceTouched(issue: Issue, now: number): number | null {
  const stamp = issue.updated_at ?? issue.created_at
  const at = Date.parse(stamp)
  if (Number.isNaN(at)) return null
  return Math.floor((now - at) / DAY_MS)
}

/** A sync run that needs a look: conflict or error, not ok/busy. */
export function syncNeedsAttention(record: SyncRunRecord | undefined): boolean {
  return (
    record !== undefined && record.outcome !== 'ok' && record.outcome !== 'busy'
  )
}

/**
 * Everything that waits for the user, most urgent kind first: sync
 * problems, open gates, long-blocked issues, stalled work. Within a
 * kind, the oldest issue comes first.
 */
export function collectAttention({
  issues,
  gates,
  sync,
  now,
}: AttentionInput): AttentionItem[] {
  const items: AttentionItem[] = []
  if (syncNeedsAttention(sync) && sync !== undefined) {
    items.push({ kind: 'sync', record: sync })
  }
  for (const gate of gates) {
    if (!gate.isClosed) items.push({ kind: 'gate', issue: gate.issue })
  }
  const blocked: AttentionItem[] = []
  const stale: AttentionItem[] = []
  for (const issue of issues) {
    const days = daysSinceTouched(issue, now)
    if (days === null) continue
    if (issue.status === 'blocked' && days >= STALE_BLOCKED_DAYS) {
      blocked.push({ kind: 'blocked', issue, days })
    } else if (issue.status === 'in_progress' && days >= STALE_ACTIVE_DAYS) {
      stale.push({ kind: 'stale', issue, days })
    }
  }
  const byAge = (a: AttentionItem, b: AttentionItem) =>
    ('days' in b ? b.days : 0) - ('days' in a ? a.days : 0)
  return [...items, ...blocked.sort(byAge), ...stale.sort(byAge)]
}
