import { describe, it, expect, beforeEach, vi } from 'vitest'
import { fireEvent, screen } from '@testing-library/react'
import { render } from '@/test/test-utils'
import { ActivityView } from './ActivityView'
import { useActivityStore } from '@/store/activity-store'
import type { ActivityEntry } from '@/lib/activity'

const REPO = '/repo'
const NOW = Date.now()

function entry(overrides: Partial<ActivityEntry>): ActivityEntry {
  return {
    key: `${overrides.issueId ?? 'c-1'}:${overrides.at ?? NOW}`,
    issueId: 'c-1',
    title: 'Sample',
    kind: 'updated',
    at: NOW,
    changes: [],
    ...overrides,
  }
}

beforeEach(() => {
  useActivityStore.setState({ byRepo: {} })
})

describe('ActivityView', () => {
  it('shows the empty state without activity', () => {
    render(<ActivityView cwd={REPO} onOpenIssue={vi.fn()} />)
    expect(screen.getByTestId('activity-empty')).toBeInTheDocument()
    expect(screen.queryByTestId('activity-clear')).not.toBeInTheDocument()
  })

  it('describes changes and opens the issue on click', () => {
    useActivityStore.setState({
      byRepo: {
        [REPO]: [
          entry({
            changes: [
              { field: 'status', from: 'open', to: 'in_progress' },
              { field: 'assignee', from: null, to: 'alice' },
              { field: 'labels', added: ['ui'], removed: ['old'] },
            ],
          }),
        ],
      },
    })
    const onOpenIssue = vi.fn()
    render(<ActivityView cwd={REPO} onOpenIssue={onOpenIssue} />)

    const row = screen.getByTestId('activity-item-c-1')
    expect(row).toHaveTextContent('Open → In Progress')
    expect(row).toHaveTextContent('assignee none → alice')
    expect(row).toHaveTextContent('+ui −old')
    fireEvent.click(row)
    expect(onOpenIssue).toHaveBeenCalledWith('c-1')
  })

  it('shows deletions without a link and clears the feed', () => {
    useActivityStore.setState({
      byRepo: {
        [REPO]: [entry({ issueId: 'c-2', kind: 'deleted', title: 'Gone' })],
      },
    })
    render(<ActivityView cwd={REPO} onOpenIssue={vi.fn()} />)

    const row = screen.getByTestId('activity-item-c-2')
    expect(row.tagName).toBe('DIV')
    expect(row).toHaveTextContent('deleted')
    fireEvent.click(screen.getByTestId('activity-clear'))
    expect(screen.getByTestId('activity-empty')).toBeInTheDocument()
  })

  it('summarises creations, renames, type and text edits', () => {
    useActivityStore.setState({
      byRepo: {
        [REPO]: [
          entry({ issueId: 'c-1', kind: 'created' }),
          entry({
            issueId: 'c-2',
            changes: [
              { field: 'title', from: 'a', to: 'b' },
              { field: 'issue_type', from: 'task', to: 'bug' },
              { field: 'details', names: ['description', 'notes'] },
            ],
          }),
          entry({ issueId: 'c-3' }),
        ],
      },
    })
    render(<ActivityView cwd={REPO} onOpenIssue={vi.fn()} />)

    expect(screen.getByTestId('activity-item-c-1')).toHaveTextContent('created')
    const edited = screen.getByTestId('activity-item-c-2')
    expect(edited).toHaveTextContent('renamed')
    expect(edited).toHaveTextContent('Task → Bug')
    expect(edited).toHaveTextContent('edited description, notes')
    expect(screen.getByTestId('activity-item-c-3')).toHaveTextContent('changed')
  })

  it('mounts a window of 300 entries and counts the day in full (E03)', async () => {
    useActivityStore.setState({
      byRepo: {
        [REPO]: Array.from({ length: 300 }, (_, i) =>
          entry({ issueId: `c-${i + 1}`, at: NOW - i * 60_000 * 10 })
        ),
      },
    })
    render(<ActivityView cwd={REPO} onOpenIssue={vi.fn()} />)
    const mounted = () => screen.queryAllByTestId(/^activity-item-/).length
    expect(mounted()).toBeGreaterThan(0)
    expect(mounted()).toBeLessThan(80)
    const scroller = screen.getByTestId('activity-list')
    expect(Number(scroller.getAttribute('data-total'))).toBeGreaterThan(300)
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      get: () => 400 * 40,
    })
    fireEvent.scroll(scroller)
    expect(await screen.findByTestId('activity-item-c-300')).toBeInTheDocument()
    expect(mounted()).toBeLessThan(80)
  })
})
