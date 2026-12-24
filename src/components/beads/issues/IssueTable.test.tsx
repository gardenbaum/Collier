import { describe, it, expect, beforeEach, vi } from 'vitest'
import { fireEvent, screen, within } from '@testing-library/react'
import { render } from '@/test/test-utils'
import type { IssueRow } from '@/lib/tauri-bindings'
import { issueRow } from '@/test/issue-rows'
import { IssuesArea } from './IssuesArea'
import { useIssueLayoutStore } from '@/store/issue-layout-store'
import { useIssueTableStore } from '@/store/issue-table-store'
import { useIssueFilterStore } from '@/store/issue-filter-store'

const { mockBdList, mockBdStatuses } = vi.hoisted(() => ({
  mockBdList: vi.fn(),
  mockBdStatuses: vi.fn(),
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: { bdList: mockBdList, bdStatuses: mockBdStatuses },
}))

const REPO = '/repo'

const issue = (id: string, overrides: Partial<IssueRow> = {}) =>
  issueRow({ id, title: `Title ${id}`, ...overrides })

beforeEach(() => {
  useIssueLayoutStore.setState({ layout: 'list', boardGroup: 'none' })
  useIssueTableStore.getState().reset()
  useIssueFilterStore.getState().clearAll()
  mockBdStatuses.mockResolvedValue({ status: 'error', error: 'n/a' })
  mockBdList.mockResolvedValue({
    status: 'ok',
    data: [
      issue('c-1', { parent: 'e-1', updated_at: '2026-12-10T00:00:00Z' }),
      issue('c-2', { status: 'in_progress' }),
      issue('e-1', { title: 'The epic', issue_type: 'epic' }),
    ],
  })
})

const headerIds = () =>
  Array.from(
    screen
      .getByTestId('issue-list-headers')
      .querySelectorAll('[role="columnheader"]')
  ).map(
    h =>
      h
        .getAttribute('data-testid')
        ?.replace(/^(sort-header-|column-header-)/, '')
        .replace(/-column$/, '') ?? ''
  )

describe('configurable issue table', () => {
  it('shows, hides and moves columns from the settings panel', async () => {
    render(<IssuesArea cwd={REPO} onOpenIssue={vi.fn()} />)
    await screen.findAllByTestId('issue-row')
    fireEvent.click(screen.getByTestId('table-settings-toggle'))
    expect(screen.getByTestId('table-column-id')).toBeDisabled()
    expect(screen.getByTestId('table-reset')).toBeDisabled()

    fireEvent.click(screen.getByTestId('table-column-updated'))
    fireEvent.click(screen.getByTestId('table-column-type'))
    // The panel lists every column, hidden ones too: two steps left
    // pass the hidden type column and then priority.
    fireEvent.click(screen.getByTestId('table-column-assignee-left'))
    fireEvent.click(screen.getByTestId('table-column-assignee-left'))
    expect(headerIds()).toEqual([
      'id',
      'title',
      'status',
      'assignee',
      'priority',
      'updated',
    ])
    const grid = screen.getByRole('grid')
    expect(grid).toHaveAttribute('aria-colcount', '6')
    const row = screen
      .getAllByTestId('issue-row')
      .find(r => r.getAttribute('data-row-id') === 'c-1')
    expect(row?.querySelector('[data-column="updated"]')).toHaveTextContent(
      new Date('2026-12-10T00:00:00Z').toLocaleDateString('en')
    )
    expect(screen.getByTestId('table-reset')).toBeEnabled()
    fireEvent.click(screen.getByTestId('table-reset'))
    expect(headerIds()).toHaveLength(6)
    expect(headerIds()).toContain('type')
  })

  it('shows the parent column and resizes a column with the keyboard', async () => {
    useIssueTableStore.getState().toggleColumn('parent')
    render(<IssuesArea cwd={REPO} onOpenIssue={vi.fn()} />)
    await screen.findAllByTestId('issue-row')
    expect(
      screen
        .getAllByTestId('issue-row')[0]
        ?.querySelector('[data-column="parent"]')
    ).toBeTruthy()

    const handle = screen.getByTestId('column-resize-status')
    expect(handle).toHaveAttribute('aria-valuenow', '130')
    fireEvent.keyDown(handle, { key: 'ArrowRight' })
    fireEvent.keyDown(handle, { key: 'ArrowRight' })
    fireEvent.keyDown(handle, { key: 'ArrowLeft' })
    fireEvent.keyDown(handle, { key: 'Enter' })
    expect(useIssueTableStore.getState().table.widths.status).toBe(140)
    expect(
      screen.getByTestId('issue-list-headers').style.gridTemplateColumns
    ).toContain('140px')
  })

  it('resizes a column by dragging its header edge', async () => {
    render(<IssuesArea cwd={REPO} onOpenIssue={vi.fn()} />)
    await screen.findAllByTestId('issue-row')
    const handle = screen.getByTestId('column-resize-assignee')
    fireEvent.pointerDown(handle, { clientX: 100 })
    fireEvent.pointerMove(window, { clientX: 160 })
    fireEvent.pointerUp(window)
    fireEvent.pointerMove(window, { clientX: 400 })
    expect(useIssueTableStore.getState().table.widths.assignee).toBe(200)
  })

  it('groups rows and folds a group', async () => {
    render(<IssuesArea cwd={REPO} onOpenIssue={vi.fn()} />)
    await screen.findAllByTestId('issue-row')
    fireEvent.click(screen.getByTestId('table-settings-toggle'))
    fireEvent.change(screen.getByTestId('table-group'), {
      target: { value: 'epic' },
    })
    const groups = screen.getAllByTestId('issue-group-row')
    expect(groups.map(g => g.getAttribute('data-group'))).toEqual(['e-1', ''])
    expect(groups[0]).toHaveTextContent('e-1 · The epic')
    expect(groups[1]).toHaveTextContent('Without epic')

    const toggle = screen.getByTestId('issue-group-toggle-none')
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(toggle)
    expect(screen.getByTestId('issue-group-toggle-none')).toHaveAttribute(
      'aria-expanded',
      'false'
    )
    expect(
      screen.getAllByTestId('issue-row').map(r => r.getAttribute('data-row-id'))
    ).toEqual(['c-1'])

    fireEvent.change(screen.getByTestId('table-group'), {
      target: { value: 'status' },
    })
    const statusGroups = screen.getAllByTestId('issue-group-row')
    expect(
      within(statusGroups[0] as HTMLElement).getByRole('button')
    ).toHaveTextContent('Open')
    fireEvent.change(screen.getByTestId('table-density'), {
      target: { value: 'compact' },
    })
    expect(useIssueTableStore.getState().table.density).toBe('compact')
  })

  it('keeps Enter on a group toggle away from global navigation', async () => {
    render(<IssuesArea cwd={REPO} onOpenIssue={vi.fn()} />)
    await screen.findAllByTestId('issue-row')
    fireEvent.click(screen.getByTestId('table-settings-toggle'))
    fireEvent.change(screen.getByTestId('table-group'), {
      target: { value: 'epic' },
    })
    const onDocumentKey = vi.fn()
    document.addEventListener('keydown', onDocumentKey)
    try {
      fireEvent.keyDown(screen.getByTestId('issue-group-toggle-none'), {
        key: 'Enter',
      })
      expect(onDocumentKey).not.toHaveBeenCalled()
    } finally {
      document.removeEventListener('keydown', onDocumentKey)
    }
  })

  it('hides the column settings on the board', async () => {
    useIssueLayoutStore.setState({ layout: 'board' })
    render(<IssuesArea cwd={REPO} onOpenIssue={vi.fn()} />)
    await screen.findByTestId('issue-board-view')
    expect(screen.queryByTestId('table-settings-toggle')).toBeNull()
  })
})
