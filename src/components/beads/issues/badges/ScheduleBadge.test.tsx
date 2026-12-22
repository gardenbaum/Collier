import { describe, expect, it } from 'vitest'
import { screen } from '@testing-library/react'
import { render } from '@/test/test-utils'
import type { Issue } from '@/lib/bindings'
import { ScheduleBadge } from './ScheduleBadge'

const NOW = Date.parse('2026-12-20T12:00:00Z')
const DAY = 86_400_000

function issue(fields: Partial<Issue>): Issue {
  return {
    id: 'x-1',
    title: 't',
    status: 'open',
    priority: 'P2',
    issue_type: 'task',
    created_at: '2026-12-01T00:00:00Z',
    ...fields,
  } as Issue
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
