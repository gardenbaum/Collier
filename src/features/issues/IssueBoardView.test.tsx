import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { render } from '@/test/test-utils'
import { IssuesArea } from './IssuesArea'
import { COLUMN_VIEWPORT_PX } from './IssueBoardView'
import { useIssueLayoutStore } from '@/store/issue-layout-store'
import { useIssueFilterStore } from '@/store/issue-filter-store'
import type { IssueRow } from '@/lib/tauri-bindings'
import { issueRow } from '@/test/issue-rows'
import { applyBatchToRows } from '@/lib/workspace-rows'
import { watcherBatch } from '@/test/workspace-rows'
import { axeViolations } from '@/test/axe'

const { mockBdList, mockBdUpdate, mockBdStatuses } = vi.hoisted(() => ({
  mockBdList: vi.fn(),
  mockBdUpdate: vi.fn(),
  mockBdStatuses: vi.fn(),
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    bdList: mockBdList,
    bdUpdate: mockBdUpdate,
    bdStatuses: mockBdStatuses,
  },
}))

const REPO = '/repo'

function issue(id: string, overrides: Partial<IssueRow> = {}): IssueRow {
  return issueRow({ id, title: `Title ${id}`, ...overrides })
}

/**
 * What Rust does when a write starts with an optimistic row: it
 * sends the row as a watcher batch at once, so the card moves.
 */
function showAsRust(cwd: string, optimistic: IssueRow | null) {
  if (optimistic === null) return
  act(() => void applyBatchToRows(watcherBatch(cwd, { upserts: [optimistic] })))
}

/** `bd update` answers `data`, after Rust showed the optimistic row. */
function bdUpdateAnswers(data: IssueRow) {
  mockBdUpdate.mockImplementation(
    (cwd: string, _id: string, _input, optimistic: IssueRow | null) => {
      showAsRust(cwd, optimistic)
      return Promise.resolve({ status: 'ok', data })
    }
  )
}

function dataTransfer() {
  const data = new Map<string, string>()
  return {
    get types() {
      return [...data.keys()]
    },
    setData: (type: string, value: string) => data.set(type, value),
    getData: (type: string) => data.get(type) ?? '',
    effectAllowed: 'all',
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  useIssueLayoutStore.setState({ layout: 'board', boardGroup: 'none' })
  useIssueFilterStore.getState().clearAll?.()
  mockBdStatuses.mockResolvedValue({ status: 'error', error: 'n/a' })
  mockBdList.mockResolvedValue({
    status: 'ok',
    data: [
      issue('c-1'),
      issue('c-2', { status: 'in_progress', assignee: 'amy' }),
    ],
  })
  mockBdUpdate.mockImplementation(
    (cwd: string, id: string, input, optimistic: IssueRow | null) => {
      showAsRust(cwd, optimistic)
      return Promise.resolve({
        status: 'ok',
        data: issue(id, { status: input.status as string }),
      })
    }
  )
})

describe('IssueBoardView', () => {
  it('shows one column per status with its cards', async () => {
    render(<IssuesArea cwd={REPO} onOpenIssue={vi.fn()} />)
    await screen.findByTestId('board-card-c-1')
    const open = screen.getByTestId('board-column-open')
    expect(within(open).getByTestId('board-card-c-1')).toBeInTheDocument()
    expect(
      within(screen.getByTestId('board-column-in_progress')).getByTestId(
        'board-card-c-2'
      )
    ).toBeInTheDocument()
    expect(screen.getByTestId('board-column-closed')).toBeInTheDocument()
    // Tempo-02 package 5: no axe violations in this state.
    expect(await axeViolations(document.body)).toEqual([])
  })

  it('moves a card by drag and drop', async () => {
    render(<IssuesArea cwd={REPO} onOpenIssue={vi.fn()} />)
    const card = await screen.findByTestId('board-card-c-1')
    const transfer = dataTransfer()
    fireEvent.dragStart(card, { dataTransfer: transfer })
    const target = screen.getByTestId('board-column-closed')
    fireEvent.dragOver(target, { dataTransfer: transfer })
    fireEvent.drop(target, { dataTransfer: transfer })
    await waitFor(() =>
      expect(mockBdUpdate).toHaveBeenCalledWith(
        REPO,
        'c-1',
        {
          status: 'closed',
        },
        expect.objectContaining({ id: 'c-1', status: 'closed' })
      )
    )
    await waitFor(() =>
      expect(
        within(screen.getByTestId('board-column-closed')).getByTestId(
          'board-card-c-1'
        )
      ).toBeInTheDocument()
    )
  })

  it('ignores a drop on the column the card is already in', async () => {
    render(<IssuesArea cwd={REPO} onOpenIssue={vi.fn()} />)
    const card = await screen.findByTestId('board-card-c-1')
    const transfer = dataTransfer()
    fireEvent.dragStart(card, { dataTransfer: transfer })
    fireEvent.drop(screen.getByTestId('board-column-open'), {
      dataTransfer: transfer,
    })
    fireEvent.dragLeave(screen.getByTestId('board-column-open'))
    expect(mockBdUpdate).not.toHaveBeenCalled()
  })

  it('moves a card with Alt+arrow keys and opens it on click', async () => {
    const onOpenIssue = vi.fn()
    render(<IssuesArea cwd={REPO} onOpenIssue={onOpenIssue} />)
    const card = await screen.findByTestId('board-card-c-2')
    fireEvent.keyDown(card, { key: 'ArrowLeft', altKey: true })
    await waitFor(() =>
      expect(mockBdUpdate).toHaveBeenCalledWith(
        REPO,
        'c-2',
        {
          status: 'open',
        },
        expect.objectContaining({ id: 'c-2', status: 'open' })
      )
    )
    fireEvent.keyDown(card, { key: 'ArrowLeft' })
    fireEvent.click(screen.getByTestId('board-card-c-1'))
    expect(onOpenIssue).toHaveBeenCalledWith('c-1')
  })

  it('keeps the focus on a card moved with the keyboard', async () => {
    bdUpdateAnswers(issue('c-2', { status: 'open', assignee: 'amy' }))
    render(<IssuesArea cwd={REPO} onOpenIssue={vi.fn()} />)
    const card = await screen.findByTestId('board-card-c-2')
    card.focus()
    fireEvent.keyDown(card, { key: 'ArrowLeft', altKey: true })
    await waitFor(() => {
      const moved = within(screen.getByTestId('board-column-open')).getByTestId(
        'board-card-c-2'
      )
      expect(moved).toHaveFocus()
    })
  })

  it('returns the focus to the card after a failed keyboard move', async () => {
    mockBdUpdate.mockResolvedValue({ status: 'error', error: 'nope' })
    render(<IssuesArea cwd={REPO} onOpenIssue={vi.fn()} />)
    const card = await screen.findByTestId('board-card-c-2')
    card.focus()
    fireEvent.keyDown(card, { key: 'ArrowLeft', altKey: true })
    await waitFor(() => expect(mockBdUpdate).toHaveBeenCalled())
    await waitFor(() => {
      const back = within(
        screen.getByTestId('board-column-in_progress')
      ).getByTestId('board-card-c-2')
      expect(back).toHaveFocus()
    })
  })

  it('does not move past the first column', async () => {
    render(<IssuesArea cwd={REPO} onOpenIssue={vi.fn()} />)
    const card = await screen.findByTestId('board-card-c-1')
    fireEvent.keyDown(card, { key: 'ArrowLeft', altKey: true })
    expect(mockBdUpdate).not.toHaveBeenCalled()
  })

  it('groups lanes by assignee', async () => {
    useIssueLayoutStore.setState({ boardGroup: 'assignee' })
    render(<IssuesArea cwd={REPO} onOpenIssue={vi.fn()} />)
    await screen.findByTestId('board-card-c-1')
    const lanes = screen.getAllByTestId('board-lane')
    expect(lanes.map(l => l.getAttribute('data-lane'))).toEqual(['amy', ''])
    expect(lanes[1]).toHaveTextContent('Unassigned')
    fireEvent.change(screen.getByTestId('board-group'), {
      target: { value: 'none' },
    })
    expect(useIssueLayoutStore.getState().boardGroup).toBe('none')
  })

  describe('virtualized columns (E01)', () => {
    const many = (count: number, status = 'open') =>
      Array.from({ length: count }, (_, i) =>
        issue(`c-${String(i + 1).padStart(3, '0')}`, { status })
      )

    const scrollColumn = (status: string, top: number) => {
      const scroller = screen.getByTestId(`board-column-scroll-${status}`)
      Object.defineProperty(scroller, 'scrollTop', {
        configurable: true,
        get: () => top,
      })
      fireEvent.scroll(scroller)
    }

    it('keeps all 501 cards reachable while mounting only a window', async () => {
      mockBdList.mockResolvedValue({ status: 'ok', data: many(501) })
      render(<IssuesArea cwd={REPO} onOpenIssue={vi.fn()} />)
      await screen.findByTestId('board-card-c-001')
      const column = screen.getByTestId('board-column-open')
      expect(column).toHaveTextContent('501')
      const mounted = () =>
        within(column).queryAllByTestId(/^board-card-/).length
      expect(mounted()).toBeGreaterThan(0)
      expect(mounted()).toBeLessThan(40)
      expect(screen.getByTestId('board-column-scroll-open').style.height).toBe(
        `${COLUMN_VIEWPORT_PX}px`
      )

      // Cards 100, 101 and 501 are reachable by scrolling.
      scrollColumn('open', 99 * 80)
      expect(await screen.findByTestId('board-card-c-100')).toBeInTheDocument()
      expect(screen.getByTestId('board-card-c-101')).toBeInTheDocument()
      expect(screen.queryByTestId('board-card-c-001')).toBeNull()
      scrollColumn('open', 501 * 80)
      expect(await screen.findByTestId('board-card-c-501')).toBeInTheDocument()
      expect(mounted()).toBeLessThan(40)
      expect(screen.queryByText(/more$/)).toBeNull()
    })

    it('mounts only the visible lanes of a large grouping', async () => {
      useIssueLayoutStore.setState({ boardGroup: 'assignee' })
      mockBdList.mockResolvedValue({
        status: 'ok',
        data: Array.from({ length: 300 }, (_, i) =>
          issue(`c-${i}`, { assignee: `a-${String(i).padStart(3, '0')}` })
        ),
      })
      render(<IssuesArea cwd={REPO} onOpenIssue={vi.fn()} />)
      await screen.findByTestId('board-card-c-0')
      expect(screen.getAllByTestId('board-lane').length).toBeLessThan(10)
      const scroller = screen.getByTestId('board-lanes-scroll')
      Object.defineProperty(scroller, 'scrollTop', {
        configurable: true,
        get: () => 300 * 260,
      })
      fireEvent.scroll(scroller)
      expect(await screen.findByTestId('board-card-c-299')).toBeInTheDocument()
      expect(screen.getAllByTestId('board-lane').length).toBeLessThan(10)
    })

    it('renders empty and custom status columns', async () => {
      mockBdStatuses.mockResolvedValue({
        status: 'ok',
        data: {
          builtin: [],
          custom: [{ name: 'review', category: 'active' }],
          statusNames: ['open', 'in_progress', 'review', 'closed'],
        },
      })
      mockBdList.mockResolvedValue({
        status: 'ok',
        data: [issue('c-1', { status: 'review' })],
      })
      render(<IssuesArea cwd={REPO} onOpenIssue={vi.fn()} />)
      const card = await screen.findByTestId('board-card-c-1')
      expect(
        within(screen.getByTestId('board-column-review')).getByTestId(
          'board-card-c-1'
        )
      ).toBe(card)
      const closed = screen.getByTestId('board-column-closed')
      expect(within(closed).queryAllByTestId(/^board-card-/)).toHaveLength(0)
      expect(closed).toHaveTextContent('0')
    })

    it('moves the last card of a long column by keyboard and keeps focus', async () => {
      const data = many(501)
      mockBdList.mockResolvedValue({ status: 'ok', data })
      bdUpdateAnswers(issue('c-501', { status: 'in_progress' }))
      render(<IssuesArea cwd={REPO} onOpenIssue={vi.fn()} />)
      await screen.findByTestId('board-card-c-001')
      scrollColumn('open', 501 * 80)
      const last = await screen.findByTestId('board-card-c-501')
      last.focus()
      fireEvent.keyDown(last, { key: 'ArrowRight', altKey: true })
      await waitFor(() =>
        expect(mockBdUpdate).toHaveBeenCalledWith(
          REPO,
          'c-501',
          {
            status: 'in_progress',
          },
          expect.objectContaining({ id: 'c-501', status: 'in_progress' })
        )
      )
      await waitFor(() => {
        const moved = within(
          screen.getByTestId('board-column-in_progress')
        ).getByTestId('board-card-c-501')
        expect(moved).toHaveFocus()
      })
    })

    it('scrolls a moved card into view before focusing it', async () => {
      const scrollTo = vi.fn()
      Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
        configurable: true,
        value: scrollTo,
      })
      try {
        // c-000 sorts first in "open"; 300 open cards keep c-300 last.
        mockBdList.mockResolvedValue({
          status: 'ok',
          data: [...many(300), issue('c-999', { status: 'in_progress' })],
        })
        bdUpdateAnswers(issue('c-999', { status: 'open' }))
        render(<IssuesArea cwd={REPO} onOpenIssue={vi.fn()} />)
        const card = await screen.findByTestId('board-card-c-999')
        // jsdom has no layout: report the virtual height as scrollHeight
        // so the virtualizer can compute how far the column may scroll.
        const scroller = screen.getByTestId('board-column-scroll-open')
        Object.defineProperty(scroller, 'scrollHeight', {
          configurable: true,
          get: () =>
            parseInt(scroller.querySelector('ul')?.style.height ?? '0'),
        })
        card.focus()
        fireEvent.keyDown(card, { key: 'ArrowLeft', altKey: true })
        // c-999 lands at the end of "open", outside the window: the
        // column scrolls towards it.
        const furthest = () =>
          Math.max(
            0,
            ...scrollTo.mock.calls.map(
              call => (call[0] as { top?: number }).top ?? 0
            )
          )
        await waitFor(() => expect(furthest()).toBeGreaterThan(200 * 76))
        const top = furthest()
        scrollColumn('open', top)
        await waitFor(() =>
          expect(screen.getByTestId('board-card-c-999')).toHaveFocus()
        )
      } finally {
        Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo')
      }
    })
  })

  it('shows a load error', async () => {
    mockBdList.mockResolvedValue({ status: 'error', error: 'boom' })
    render(<IssuesArea cwd={REPO} onOpenIssue={vi.fn()} />)
    expect(await screen.findByTestId('board-error')).toBeInTheDocument()
    screen.getByTestId('board-error-retry').click()
  })

  it('switches between list and board', async () => {
    render(<IssuesArea cwd={REPO} onOpenIssue={vi.fn()} />)
    await screen.findByTestId('issue-board-view')
    fireEvent.click(screen.getByTestId('issue-layout-list'))
    expect(await screen.findByTestId('issue-list-view')).toBeInTheDocument()
    expect(screen.getByTestId('issue-layout-list')).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    fireEvent.click(screen.getByTestId('issue-layout-board'))
    expect(useIssueLayoutStore.getState().layout).toBe('board')
  })

  it('folds the filter panel and counts the active filters', async () => {
    useIssueLayoutStore.setState({ layout: 'list', filtersOpen: true })
    render(<IssuesArea cwd={REPO} onOpenIssue={vi.fn()} />)
    const toggle = screen.getByTestId('issue-filter-toggle')
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByTestId('issue-filter-panel')).toBeInTheDocument()
    expect(screen.queryByTestId('issue-filter-count')).toBeNull()

    fireEvent.click(screen.getByTestId('sidebar-filter-status-chip-open'))
    expect(screen.getByTestId('issue-filter-count')).toHaveTextContent('1')

    fireEvent.click(toggle)
    expect(useIssueLayoutStore.getState().filtersOpen).toBe(false)
    expect(screen.queryByTestId('issue-filter-panel')).toBeNull()
    // Folded, the count still tells that the list is narrowed.
    expect(screen.getByTestId('issue-filter-count')).toHaveTextContent('1')
  })

  it('shows one Clear all: in the chip row for the list, in the bar for the board', async () => {
    useIssueFilterStore.setState({ status: ['open'] })
    useIssueLayoutStore.setState({ layout: 'list', filtersOpen: true })
    const { unmount } = render(<IssuesArea cwd={REPO} onOpenIssue={vi.fn()} />)
    expect(await screen.findAllByText('Clear all')).toHaveLength(1)
    expect(screen.getByTestId('filter-clear-all')).toBeInTheDocument()
    expect(screen.queryByTestId('sidebar-filter-clear-all')).toBeNull()
    unmount()

    useIssueLayoutStore.setState({ layout: 'board' })
    render(<IssuesArea cwd={REPO} onOpenIssue={vi.fn()} />)
    await screen.findByTestId('issue-board-view')
    expect(screen.getAllByText('Clear all')).toHaveLength(1)
    expect(screen.getByTestId('sidebar-filter-clear-all')).toBeInTheDocument()
  })
})
