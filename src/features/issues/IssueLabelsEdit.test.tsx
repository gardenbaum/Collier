/**
 * Tests for IssueLabelsEdit (Collier-amv): add with suggestions,
 * remove, and propagation to children on epics.
 */
import { issuesFromFacetMocks } from '@/test/facet-fixtures'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from '@/test/test-utils'
import type { Issue } from '@/lib/bindings'

const {
  mockBdLabelAdd,
  mockBdLabelRemove,
  mockBdLabelPropagate,
  mockBdLabelListAll,
  mockBdListFacets,
} = vi.hoisted(() => ({
  mockBdLabelAdd: vi.fn(),
  mockBdLabelRemove: vi.fn(),
  mockBdLabelPropagate: vi.fn(),
  mockBdLabelListAll: vi.fn(),
  mockBdListFacets: vi.fn(),
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    bdFacets: async (cwd: string) =>
      (await import('@/test/facets')).facetsVia(mockBdListFacets, cwd),
    bdLabelAdd: mockBdLabelAdd,
    bdLabelRemove: mockBdLabelRemove,
    bdLabelPropagate: mockBdLabelPropagate,
    bdList: mockBdListFacets,
  },
}))

const importSut = () => import('./IssueLabelsEdit')

const issue: Issue = {
  id: 'beads-42',
  title: 'Original title',
  status: 'open',
  priority: 2,
  issue_type: 'task',
  created_at: '2026-06-17T00:00:00Z',
  updated_at: null,
  closed_at: null,
  description: null,
  owner: null,
  labels: [{ name: 'backend', color: null }],
  dependencies: [],
  dependency_count: 0,
  dependent_count: 0,
  comment_count: 0,
  parent: null,
  acceptance_criteria: null,
  external_ref: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  // Facets are counted from the issue dataset; see facet-fixtures.
  mockBdListFacets.mockImplementation(() =>
    issuesFromFacetMocks(mockBdLabelListAll, vi.fn())
  )
  mockBdLabelAdd.mockResolvedValue({ status: 'ok', data: null })
  mockBdLabelRemove.mockResolvedValue({ status: 'ok', data: null })
  mockBdLabelPropagate.mockResolvedValue({
    status: 'ok',
    data: { added: 1, skipped: 0, errors: [] },
  })
  mockBdLabelListAll.mockResolvedValue({
    status: 'ok',
    data: [
      { label: 'backend', count: 3 },
      { label: 'frontend', count: 2 },
    ],
  })
})

describe('IssueLabelsEdit', () => {
  it('renders current labels as removable chips', async () => {
    const { IssueLabelsEdit } = await importSut()
    render(<IssueLabelsEdit cwd="/repo" issue={issue} />)
    fireEvent.click(screen.getByTestId('issue-label-open'))

    expect(screen.getByText('backend')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Remove label backend' })
    ).toBeInTheDocument()
  })

  it('offers existing labels the issue does not have yet as suggestions', async () => {
    const { IssueLabelsEdit } = await importSut()
    render(<IssueLabelsEdit cwd="/repo" issue={issue} />)
    fireEvent.click(screen.getByTestId('issue-label-open'))
    const input = screen.getByTestId('issue-label-input')

    await waitFor(() => {
      const listId = input.getAttribute('list') ?? ''
      const datalist = document.getElementById(listId)
      const options = Array.from(datalist?.querySelectorAll('option') ?? [])
      expect(options.map(o => o.getAttribute('value'))).toEqual(['frontend'])
    })
  })

  it('adds a label on submit', async () => {
    const { IssueLabelsEdit } = await importSut()
    render(<IssueLabelsEdit cwd="/repo" issue={issue} />)
    fireEvent.click(screen.getByTestId('issue-label-open'))

    fireEvent.change(screen.getByTestId('issue-label-input'), {
      target: { value: ' frontend ' },
    })
    fireEvent.submit(screen.getByTestId('issue-label-add-form'))

    await waitFor(() => {
      expect(mockBdLabelAdd).toHaveBeenCalledWith(
        '/repo',
        'beads-42',
        'frontend'
      )
    })
    expect(mockBdLabelPropagate).not.toHaveBeenCalled()
    await waitFor(() => {
      expect(
        (screen.getByTestId('issue-label-input') as HTMLInputElement).value
      ).toBe('')
    })
  })

  it('does not add a label the issue already has', async () => {
    const { IssueLabelsEdit } = await importSut()
    render(<IssueLabelsEdit cwd="/repo" issue={issue} />)
    fireEvent.click(screen.getByTestId('issue-label-open'))

    fireEvent.change(screen.getByTestId('issue-label-input'), {
      target: { value: 'backend' },
    })
    expect(
      (screen.getByTestId('issue-label-add') as HTMLButtonElement).disabled
    ).toBe(true)
    fireEvent.submit(screen.getByTestId('issue-label-add-form'))
    expect(mockBdLabelAdd).not.toHaveBeenCalled()
  })

  it('removes a label via its chip', async () => {
    const { IssueLabelsEdit } = await importSut()
    render(<IssueLabelsEdit cwd="/repo" issue={issue} />)
    fireEvent.click(screen.getByTestId('issue-label-open'))

    fireEvent.click(
      screen.getByRole('button', { name: 'Remove label backend' })
    )

    await waitFor(() => {
      expect(mockBdLabelRemove).toHaveBeenCalledWith(
        '/repo',
        'beads-42',
        'backend'
      )
    })
  })

  it('shows the propagate option only for epics', async () => {
    const { IssueLabelsEdit } = await importSut()
    const { rerender } = render(<IssueLabelsEdit cwd="/repo" issue={issue} />)
    fireEvent.click(screen.getByTestId('issue-label-open'))
    expect(screen.queryByTestId('issue-label-propagate')).toBeNull()

    rerender(
      <IssueLabelsEdit cwd="/repo" issue={{ ...issue, issue_type: 'epic' }} />
    )
    expect(screen.getByTestId('issue-label-propagate')).toBeInTheDocument()
  })

  it('passes a new label on to the children of an epic when asked', async () => {
    const { IssueLabelsEdit } = await importSut()
    render(
      <IssueLabelsEdit cwd="/repo" issue={{ ...issue, issue_type: 'epic' }} />
    )
    fireEvent.click(screen.getByTestId('issue-label-open'))

    fireEvent.click(screen.getByTestId('issue-label-propagate'))
    fireEvent.change(screen.getByTestId('issue-label-input'), {
      target: { value: 'q1' },
    })
    fireEvent.submit(screen.getByTestId('issue-label-add-form'))

    await waitFor(() => {
      expect(mockBdLabelPropagate).toHaveBeenCalledWith(
        '/repo',
        'beads-42',
        'q1'
      )
    })
    expect(mockBdLabelAdd).toHaveBeenCalledWith('/repo', 'beads-42', 'q1')
  })

  it('shows the bd error when adding fails', async () => {
    mockBdLabelAdd.mockResolvedValue({
      status: 'error',
      error: { type: 'NonZeroExit', code: 1, stderr: 'label boom' },
    })
    const { IssueLabelsEdit } = await importSut()
    render(<IssueLabelsEdit cwd="/repo" issue={issue} />)
    fireEvent.click(screen.getByTestId('issue-label-open'))

    fireEvent.change(screen.getByTestId('issue-label-input'), {
      target: { value: 'x' },
    })
    fireEvent.submit(screen.getByTestId('issue-label-add-form'))

    await waitFor(() => {
      expect(screen.getByTestId('issue-label-error').textContent).toContain(
        'label boom'
      )
    })
  })

  it('passes an existing epic label on to the children again (Collier-y84)', async () => {
    const { IssueLabelsEdit } = await importSut()
    render(
      <IssueLabelsEdit cwd="/repo" issue={{ ...issue, issue_type: 'epic' }} />
    )
    fireEvent.click(screen.getByTestId('issue-label-open'))

    fireEvent.click(screen.getByTestId('issue-label-propagate'))
    fireEvent.change(screen.getByTestId('issue-label-input'), {
      target: { value: 'backend' },
    })
    expect(screen.getByTestId('issue-label-add')).not.toBeDisabled()
    fireEvent.click(screen.getByTestId('issue-label-add'))

    await waitFor(() => {
      expect(mockBdLabelPropagate).toHaveBeenCalledWith(
        '/repo',
        'beads-42',
        'backend'
      )
    })
    expect(mockBdLabelAdd).not.toHaveBeenCalled()
  })

  it('keeps an existing label blocked when nothing is passed on', async () => {
    const { IssueLabelsEdit } = await importSut()
    render(<IssueLabelsEdit cwd="/repo" issue={issue} />)
    fireEvent.click(screen.getByTestId('issue-label-open'))

    fireEvent.change(screen.getByTestId('issue-label-input'), {
      target: { value: 'backend' },
    })

    expect(screen.getByTestId('issue-label-add')).toBeDisabled()
  })

  it('disables chip removal while a label write runs (Collier-4zg)', async () => {
    mockBdLabelAdd.mockReturnValue(new Promise(() => undefined))
    const { IssueLabelsEdit } = await importSut()
    render(<IssueLabelsEdit cwd="/repo" issue={issue} />)
    fireEvent.click(screen.getByTestId('issue-label-open'))

    fireEvent.change(screen.getByTestId('issue-label-input'), {
      target: { value: 'frontend' },
    })
    fireEvent.click(screen.getByTestId('issue-label-add'))

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Remove label backend' })
      ).toBeDisabled()
    })
  })

  it('focuses the input on an edit-labels request (Collier-0c0)', async () => {
    const { useUIStore } = await import('@/store/ui-store')
    const { IssueLabelsEdit } = await importSut()
    render(<IssueLabelsEdit cwd="/repo" issue={issue} />)
    expect(screen.queryByTestId('issue-label-input')).toBeNull()

    act(() => useUIStore.getState().requestIssueAction('labels', 'beads-42'))

    expect(screen.getByTestId('issue-label-input')).toHaveFocus()
    expect(useUIStore.getState().issueActionRequest).toBeNull()
  })

  it('keeps the input folded behind «+ Label» until asked', async () => {
    const { IssueLabelsEdit } = await importSut()
    render(<IssueLabelsEdit cwd="/repo" issue={issue} />)
    expect(screen.queryByTestId('issue-label-input')).toBeNull()

    fireEvent.click(screen.getByTestId('issue-label-open'))
    const input = screen.getByTestId('issue-label-input')
    expect(input).toHaveFocus()
    expect(screen.queryByTestId('issue-label-open')).toBeNull()

    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByTestId('issue-label-input')).toBeNull()
    expect(screen.getByTestId('issue-label-open')).toBeInTheDocument()
  })
})
