import { describe, expect, it } from 'vitest'
import i18n from '@/i18n/config'
import type { IssueRow } from '@/lib/tauri-bindings'
import { issueRow } from '@/test/issue-rows'
import parity from '@/test/fixtures/schedule-parity.json'
import {
  dueState,
  fromDateInput,
  isDeferred,
  matchesSchedule,
  overdueText,
  toDateInput,
} from './schedule'

const NOW = Date.parse('2026-12-20T12:00:00Z')
const HOUR = 3_600_000

function issue(fields: Partial<IssueRow>): IssueRow {
  return issueRow({ id: 'x-1', title: 't', ...fields })
}

const at = (offsetHours: number) =>
  new Date(NOW + offsetHours * HOUR).toISOString()

describe('dueState', () => {
  it('is null without a due date or with an unparsable one', () => {
    expect(dueState(issue({}), NOW, 48)).toBeNull()
    expect(dueState(issue({ due_at: '' }), NOW, 48)).toBeNull()
    expect(dueState(issue({ due_at: 'soon' }), NOW, 48)).toBeNull()
  })

  it('tells overdue, due soon and later apart', () => {
    expect(dueState(issue({ due_at: at(-1) }), NOW, 48)).toBe('overdue')
    expect(dueState(issue({ due_at: at(47) }), NOW, 48)).toBe('dueSoon')
    expect(dueState(issue({ due_at: at(48) }), NOW, 48)).toBe('dueSoon')
    expect(dueState(issue({ due_at: at(49) }), NOW, 48)).toBe('later')
  })

  it('never calls a closed issue overdue', () => {
    expect(
      dueState(issue({ due_at: at(-99), status: 'closed' }), NOW, 48)
    ).toBe('later')
  })
})

describe('dueState against Rust (schedule-parity.json)', () => {
  for (const c of parity.cases) {
    it(c.name, () => {
      expect(
        dueState(
          issue({ status: c.status as IssueRow['status'], due_at: c.due_at }),
          Date.parse(c.now),
          c.due_soon_hours
        )
      ).toBe(c.expect)
    })
  }

  it('calls nothing due soon while the threshold is unknown', () => {
    expect(dueState(issue({ due_at: at(3) }), NOW, undefined)).toBe('later')
    expect(dueState(issue({ due_at: at(-3) }), NOW, undefined)).toBe('overdue')
  })
})

describe('isDeferred', () => {
  it('is true only while defer_until lies ahead', () => {
    expect(isDeferred(issue({ defer_until: at(5) }), NOW)).toBe(true)
    expect(isDeferred(issue({ defer_until: at(-5) }), NOW)).toBe(false)
    expect(isDeferred(issue({ defer_until: null }), NOW)).toBe(false)
  })
})

describe('matchesSchedule', () => {
  const late = issue({ due_at: at(-2) })
  const soon = issue({ due_at: at(3) })
  const deferred = issue({ defer_until: at(30) })
  const plain = issue({})

  it('lets everything through without a selection', () => {
    expect(matchesSchedule(plain, [], NOW, 48)).toBe(true)
  })

  it('ORs the selected states', () => {
    const wanted = ['overdue', 'deferred'] as const
    expect(matchesSchedule(late, wanted, NOW, 48)).toBe(true)
    expect(matchesSchedule(deferred, wanted, NOW, 48)).toBe(true)
    expect(matchesSchedule(soon, wanted, NOW, 48)).toBe(false)
    expect(matchesSchedule(plain, wanted, NOW, 48)).toBe(false)
    expect(matchesSchedule(soon, ['dueSoon'], NOW, 48)).toBe(true)
  })
})

describe('date input conversion', () => {
  it('round-trips a local date', () => {
    expect(toDateInput(fromDateInput('2026-12-31', true))).toBe('2026-12-31')
    expect(toDateInput(fromDateInput('2026-01-05', false))).toBe('2026-01-05')
  })

  it('uses the start and the end of the local day', () => {
    const start = Date.parse(fromDateInput('2026-03-10', false))
    const end = Date.parse(fromDateInput('2026-03-10', true))
    expect(end - start).toBe(24 * HOUR - 1000)
    expect(new Date(start).getHours()).toBe(0)
  })

  it('clears on empty or malformed input', () => {
    expect(fromDateInput('', true)).toBe('')
    expect(fromDateInput('31.12.2026', true)).toBe('')
    expect(toDateInput(null)).toBe('')
    expect(toDateInput('nope')).toBe('')
  })
})

describe('overdueText', () => {
  it('says overdue today below one day, else counts days', () => {
    const t = i18n.t.bind(i18n)
    expect(overdueText(t, 0)).toBe('Overdue')
    expect(overdueText(t, 1)).toBe('Overdue by 1 day')
    expect(overdueText(t, 3)).toBe('Overdue by 3 days')
  })
})
