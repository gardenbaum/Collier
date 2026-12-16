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
 *   - orphaned claims: issues `in_progress` without a change for the
 *     configured number of hours (default 24, see `isOrphaned` in
 *     `agents.ts`), the same rule the Agents view uses.
 *
 * "Since" for issues is `updated_at` (falling back to `created_at`):
 * bd moves it on every write, so a stuck issue is one nobody touched.
 */
import type { GateEntry, Issue } from '@/lib/bindings'
import { hoursSinceTouched } from '@/lib/agents'
import type { SyncRunRecord } from '@/store/sync-store'

export const STALE_BLOCKED_DAYS = 7

export type AttentionItem =
  | { kind: 'gate'; issue: Issue }
  | { kind: 'sync'; record: SyncRunRecord }
  | { kind: 'blocked'; issue: Issue; days: number }
  | { kind: 'orphaned'; issue: Issue; hours: number }

export interface AttentionInput {
  issues: readonly Issue[]
  gates: readonly GateEntry[]
  sync: SyncRunRecord | undefined
  /** Epoch ms; injected for tests. */
  now: number
  /** Hours after which an in-progress claim counts as orphaned. */
  orphanHours: number
}

/** A sync run that needs a look: conflict or error, not ok/busy. */
export function syncNeedsAttention(record: SyncRunRecord | undefined): boolean {
  return (
    record !== undefined && record.outcome !== 'ok' && record.outcome !== 'busy'
  )
}

/**
 * Everything that waits for the user, most urgent kind first: sync
 * problems, open gates, long-blocked issues, orphaned claims. Within
 * a kind, the oldest issue comes first.
 */
export function collectAttention({
  issues,
  gates,
  sync,
  now,
  orphanHours,
}: AttentionInput): AttentionItem[] {
  const items: AttentionItem[] = []
  if (syncNeedsAttention(sync) && sync !== undefined) {
    items.push({ kind: 'sync', record: sync })
  }
  for (const gate of gates) {
    if (!gate.isClosed) items.push({ kind: 'gate', issue: gate.issue })
  }
  const blocked: { item: AttentionItem; age: number }[] = []
  const orphaned: { item: AttentionItem; age: number }[] = []
  for (const issue of issues) {
    const hours = hoursSinceTouched(issue, now)
    if (hours === null) continue
    if (issue.status === 'in_progress' && hours >= orphanHours) {
      orphaned.push({ item: { kind: 'orphaned', issue, hours }, age: hours })
      continue
    }
    const days = Math.floor(hours / 24)
    if (issue.status === 'blocked' && days >= STALE_BLOCKED_DAYS) {
      blocked.push({ item: { kind: 'blocked', issue, days }, age: days })
    }
  }
  const oldestFirst = (list: { item: AttentionItem; age: number }[]) =>
    list.sort((a, b) => b.age - a.age).map(entry => entry.item)
  return [...items, ...oldestFirst(blocked), ...oldestFirst(orphaned)]
}
