import { describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import { render } from '@/test/test-utils'
import type { IssueRow } from '@/lib/tauri-bindings'
import { issueRow } from '@/test/issue-rows'
import { ScheduleBadge } from './ScheduleBadge'

// The thresholds come from the preferences Rust holds (`useRules`).
vi.mock('@/services/preferences', () => ({
  useRules: () => ({
    orphan_hours: 24,
    stale_blocked_days: 7,
    due_soon_hours: 48,
  }),
}))

const NOW = Date.parse('2026-12-20T12:00:00Z')
const DAY = 86_400_000

function issue(fields: Partial<IssueRow>): IssueRow {
  return issueRow({ id: 'x-1', title: 't', ...fields })
}

describe('ScheduleBadge', () => {
  it('renders nothing without dates', () => {
    const { container } = render(<ScheduleBadge issue={issue({})} now={NOW} />)
    expect(container.firstChild).toBeNull()
  })

  it('shows how long an issue is overdue', () => {
    render(
      <ScheduleBadge
        issue={issue({ due_at: new Date(NOW - 2.5 * DAY).toISOString() })}
        now={NOW}
      />
    )
    const due = screen.getByTestId('schedule-badge-due')
    expect(due.dataset.dueState).toBe('overdue')
    expect(due.textContent).toBe('Overdue by 2 days')
  })

  it('shows the date of an issue due soon and of a deferral', () => {
    render(
      <ScheduleBadge
        issue={issue({
          due_at: new Date(NOW + DAY).toISOString(),
          defer_until: new Date(NOW + 3 * DAY).toISOString(),
        })}
        now={NOW}
        variant="header"
      />
    )
    expect(screen.getByTestId('schedule-badge-due').dataset.dueState).toBe(
      'dueSoon'
    )
    const deferred = screen.getByTestId('schedule-badge-deferred')
    expect(deferred.getAttribute('title')).toMatch(/^Deferred until /)
  })

  it('falls back to the shared clock', () => {
    render(<ScheduleBadge issue={issue({ due_at: '2000-01-01T00:00:00Z' })} />)
    expect(screen.getByTestId('schedule-badge-due').dataset.dueState).toBe(
      'overdue'
    )
  })
})
