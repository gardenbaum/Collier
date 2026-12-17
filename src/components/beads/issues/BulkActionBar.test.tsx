/**
 * Tests for BulkActionBar (Collier-qht): one bd call per bulk action
 * over every ticked issue, then a refetch.
 */
import { issuesFromFacetMocks } from '@/test/facet-fixtures'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from '@/test/test-utils'

const {
  mockBdBulkClose,
  mockBdBulkUpdate,
  mockBdBulkLabelAdd,
  mockBdAssigneeListAll,
  mockBdListFacets,
} = vi.hoisted(() => ({
  mockBdBulkClose: vi.fn(),
  mockBdBulkUpdate: vi.fn(),
  mockBdBulkLabelAdd: vi.fn(),
  mockBdAssigneeListAll: vi.fn(),
  mockBdListFacets: vi.fn(),
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    bdFacets: async (cwd: string) =>
      (await import('@/test/facets')).facetsVia(mockBdListFacets, cwd),
    bdBulkClose: mockBdBulkClose,
    bdBulkUpdate: mockBdBulkUpdate,
    bdBulkLabelAdd: mockBdBulkLabelAdd,
    bdList: mockBdListFacets,
  },
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

const importSut = () => import('./BulkActionBar')

const ids = ['bd-1', 'bd-2']

async function renderBar(
  overrides: Partial<{
    visibleCount: number
    onSelectAll: () => void
    onClear: () => void
  }> = {}
) {
  const { BulkActionBar } = await importSut()
  const props = {
    cwd: '/repo',
    selectedIds: ids,
    visibleCount: 5,
    onSelectAll: vi.fn(),
    onClear: vi.fn(),
    ...overrides,
  }
  render(<BulkActionBar {...props} />)
  return props
}

beforeEach(() => {
  vi.clearAllMocks()
  // Facets are counted from the issue dataset; see facet-fixtures.
  mockBdListFacets.mockImplementation(() =>
    issuesFromFacetMocks(vi.fn(), mockBdAssigneeListAll)
  )
  const ok = { status: 'ok', data: null }
  mockBdBulkClose.mockResolvedValue(ok)
  mockBdBulkUpdate.mockResolvedValue(ok)
  mockBdBulkLabelAdd.mockResolvedValue(ok)
  mockBdAssigneeListAll.mockResolvedValue({
    status: 'ok',
    data: [{ assignee: 'alice', count: 2 }],
  })
})

describe('BulkActionBar', () => {
  it('shows the count and closes every selected issue, then clears', async () => {
    const props = await renderBar()
    expect(screen.getByTestId('bulk-count').textContent).toBe('2 selected')

    fireEvent.click(screen.getByTestId('bulk-close'))

    await waitFor(() => {
      expect(mockBdBulkClose).toHaveBeenCalledWith('/repo', ids, null)
    })
    await waitFor(() => {
      expect(props.onClear).toHaveBeenCalled()
    })
  })

  it('sets the priority as a bare number', async () => {
    await renderBar()
    fireEvent.change(screen.getByTestId('bulk-priority'), {
      target: { value: '1' },
    })
    await waitFor(() => {
      expect(mockBdBulkUpdate).toHaveBeenCalledWith('/repo', ids, {
        priority: 1,
      })
    })
  })

  it('assigns to a known assignee and can unassign', async () => {
    await renderBar()
    await screen.findByRole('option', { name: 'alice' })
    fireEvent.change(screen.getByTestId('bulk-assignee'), {
      target: { value: 'alice' },
    })
    await waitFor(() => {
      expect(mockBdBulkUpdate).toHaveBeenCalledWith('/repo', ids, {
        assignee: 'alice',
      })
    })
    fireEvent.change(screen.getByTestId('bulk-assignee'), {
      target: { value: '__unassigned__' },
    })
    await waitFor(() => {
      expect(mockBdBulkUpdate).toHaveBeenCalledWith('/repo', ids, {
        assignee: '',
      })
    })
  })

  it('adds a trimmed label and empties the input', async () => {
    await renderBar()
    const input = screen.getByTestId('bulk-label-input') as HTMLInputElement
    expect(screen.getByTestId('bulk-label-add')).toBeDisabled()
    fireEvent.change(input, { target: { value: ' urgent ' } })
    fireEvent.click(screen.getByTestId('bulk-label-add'))
    await waitFor(() => {
      expect(mockBdBulkLabelAdd).toHaveBeenCalledWith('/repo', ids, 'urgent')
    })
    await waitFor(() => {
      expect(input.value).toBe('')
    })
  })

  it('shows the bd error inline', async () => {
    mockBdBulkClose.mockResolvedValue({
      status: 'error',
      error: { type: 'NonZeroExit', code: 1, stderr: 'cannot close bd-2' },
    })
    const props = await renderBar()
    fireEvent.click(screen.getByTestId('bulk-close'))
    expect(await screen.findByTestId('bulk-error')).toBeInTheDocument()
    expect(screen.getByTestId('bulk-partial')).toBeInTheDocument()
    expect(props.onClear).not.toHaveBeenCalled()
  })

  it('does not claim a partial change for other errors', async () => {
    mockBdBulkClose.mockResolvedValue({
      status: 'error',
      error: { type: 'Timeout', seconds: 30 },
    })
    await renderBar()
    fireEvent.click(screen.getByTestId('bulk-close'))
    expect(await screen.findByTestId('bulk-error')).toBeInTheDocument()
    expect(screen.queryByTestId('bulk-partial')).toBeNull()
  })

  it('offers Select all only while not everything is selected', async () => {
    const props = await renderBar()
    fireEvent.click(screen.getByTestId('bulk-select-all'))
    expect(props.onSelectAll).toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('bulk-clear'))
    expect(props.onClear).toHaveBeenCalled()
  })

  it('hides Select all when every visible issue is selected', async () => {
    await renderBar({ visibleCount: 2 })
    expect(screen.queryByTestId('bulk-select-all')).toBeNull()
  })
})
