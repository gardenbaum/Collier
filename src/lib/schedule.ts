/**
 * Due dates and deferral (`bd update --due` / `--defer`).
 *
 * bd stores `due_at` and `defer_until` as RFC 3339 times. Collier
 * derives three states from them, evaluated against "now":
 *
 *   - overdue:  `due_at` lies in the past and the issue is not closed
 *   - dueSoon:  `due_at` lies within the next `due_soon_hours` (a
 *               setting held in Rust, `beads/rules.rs`)
 *   - deferred: `defer_until` lies in the future (bd hides the issue
 *               from `bd ready` until then)
 *
 * The same rules drive the list and board badges and the sidebar's
 * «Termine» filter. «Braucht dich» gets its overdue issues from Rust
 * (`beads/insights.rs`), with the same overdue rule.
 */
import type { TFunction } from 'i18next'
import type { IssueRow } from '@/lib/tauri-bindings'

/**
 * What the schedule reads of an issue. A list row and a detail both
 * have it.
 */
export type Scheduled = Pick<IssueRow, 'status' | 'due_at' | 'defer_until'>

export const SCHEDULE_FILTERS = ['overdue', 'dueSoon', 'deferred'] as const
export type ScheduleFilter = (typeof SCHEDULE_FILTERS)[number]

const HOUR_MS = 3_600_000

function timeOf(value: string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? null : ms
}

export type DueState = 'overdue' | 'dueSoon' | 'later'

/**
 * The due state of `issue` at `now`, or null without a due date. The
 * rule is Rust's (`rules::due_state`); `schedule-parity.json` holds
 * both to the same answers. Without `dueSoonHours` (preferences still
 * loading) nothing is due soon yet.
 */
export function dueState(
  issue: Scheduled,
  now: number,
  dueSoonHours: number | undefined
): DueState | null {
  const due = timeOf(issue.due_at)
  if (due === null) return null
  if (issue.status === 'closed') return 'later'
  if (due < now) return 'overdue'
  if (dueSoonHours !== undefined && due - now <= dueSoonHours * HOUR_MS) {
    return 'dueSoon'
  }
  return 'later'
}

/** True while `defer_until` lies in the future. */
export function isDeferred(issue: Scheduled, now: number): boolean {
  const until = timeOf(issue.defer_until)
  return until !== null && until > now
}

/** Does `issue` match one of the selected schedule filters (OR)? */
export function matchesSchedule(
  issue: Scheduled,
  wanted: readonly ScheduleFilter[],
  now: number,
  dueSoonHours: number | undefined
): boolean {
  if (wanted.length === 0) return true
  const due = dueState(issue, now, dueSoonHours)
  return wanted.some(want =>
    want === 'deferred' ? isDeferred(issue, now) : due === want
  )
}

/**
 * The `YYYY-MM-DD` form of an RFC 3339 time in the local time zone,
 * for `<input type="date">`; '' without a date.
 */
export function toDateInput(value: string | null | undefined): string {
  const ms = timeOf(value)
  if (ms === null) return ''
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/**
 * The RFC 3339 (UTC) time bd gets for a `YYYY-MM-DD` date picked in
 * the local time zone: the start of that day for a deferral (the
 * issue wakes that morning), its last second for a due date (the
 * issue turns overdue once the day is over). '' clears the field.
 */
export function fromDateInput(date: string, endOfDay: boolean): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (match === null) return ''
  const [, y, m, d] = match.map(Number) as [number, number, number, number]
  const local = endOfDay
    ? new Date(y, m - 1, d, 23, 59, 59)
    : new Date(y, m - 1, d, 0, 0, 0)
  return local.toISOString().replace(/\.\d{3}Z$/, 'Z')
}

/** "Overdue" text for whole `days` past the due date. */
export function overdueText(t: TFunction, days: number): string {
  return days < 1
    ? t('beads.schedule.overdueToday')
    : t('beads.schedule.overdue', { count: days })
}
