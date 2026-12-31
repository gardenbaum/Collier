/**
 * Tests for IssueActions (Collier-amv): close with optional reason,
 * reopen, and delete gated by typing the issue id.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render } from '@/test/test-utils'
import type { Issue } from '@/lib/bindings'
import { toIssueRow } from '@/test/issue-rows'
import { getWorkspaceRows } from '@/lib/workspace-rows'
import { seedWorkspaceRows } from '@/test/workspace-rows'
import { issueCommands, registerCommands } from '@/lib/commands'
import { useUIStore } from '@/store/ui-store'
import { useWorkspaceStore } from '@/store/workspace-store'

const { mockBdClose, mockBdReopen, mockBdDelete, mockBdUpdate } = vi.hoisted(
  () => ({
    mockBdUpdate: vi.fn(),
    mockBdClose: vi.fn(),
    mockBdReopen: vi.fn(),
    mockBdDelete: vi.fn(),
  })
)

vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    bdUpdate: mockBdUpdate,
    bdClose: mockBdClose,
    bdReopen: mockBdReopen,
    bdDelete: mockBdDelete,
  },
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

const importSut = () => import('./IssueActions')

const openIssue: Issue = {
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
  labels: [],
  dependencies: [],
  dependency_count: 0,
  dependent_count: 0,
  comment_count: 0,
  parent: null,
  acceptance_criteria: null,
  external_ref: null,
}

const closedIssue: Issue = { ...openIssue, status: 'closed' }

beforeEach(() => {
  vi.clearAllMocks()
  // The buttons run the drawer commands (Collier-0c0).
  registerCommands(issueCommands)
  useWorkspaceStore.setState({ repoPath: '/repo', selectedIssueId: 'beads-42' })
  useUIStore.setState({ issueActionRequest: null })
  mockBdClose.mockResolvedValue({ status: 'ok', data: closedIssue })
  mockBdReopen.mockResolvedValue({ status: 'ok', data: openIssue })
  mockBdDelete.mockResolvedValue({ status: 'ok', data: null })
})

/** Opens the «More» menu and picks one of its items. */
function chooseMoreItem(testId: string) {
  fireEvent.keyDown(screen.getByTestId('issue-action-more'), { key: 'Enter' })
  fireEvent.click(screen.getByTestId(testId))
}

describe('IssueActions', () => {
  it('claims an open issue in one click (Collier-3rb)', async () => {
    mockBdUpdate.mockResolvedValue({
      status: 'ok',
      data: { ...openIssue, status: 'in_progress', assignee: 'me' },
    })
    const { IssueActions } = await importSut()
    render(<IssueActions cwd="/repo" issue={openIssue} onDeleted={vi.fn()} />)

    fireEvent.click(screen.getByTestId('issue-action-claim'))

    await waitFor(() => {
      expect(mockBdUpdate).toHaveBeenCalledWith(
        '/repo',
        'beads-42',
        {
          claim: true,
        },
        null
      )
    })
  })

  it('hides Take over for in-progress and closed issues', async () => {
    const { IssueActions } = await importSut()
    const { rerender } = render(
      <IssueActions
        cwd="/repo"
        issue={{ ...openIssue, status: 'in_progress' }}
        onDeleted={vi.fn()}
      />
    )
    expect(screen.queryByTestId('issue-action-claim')).toBeNull()
    rerender(
      <IssueActions cwd="/repo" issue={closedIssue} onDeleted={vi.fn()} />
    )
    expect(screen.queryByTestId('issue-action-claim')).toBeNull()
  })

  it('shows the bd error when claiming fails', async () => {
    mockBdUpdate.mockResolvedValue({
      status: 'error',
      error: { type: 'NonZeroExit', code: 1, stderr: 'already claimed by bob' },
    })
    const { IssueActions } = await importSut()
    render(<IssueActions cwd="/repo" issue={openIssue} onDeleted={vi.fn()} />)

    fireEvent.click(screen.getByTestId('issue-action-claim'))

    expect(await screen.findByTestId('issue-action-error')).toBeInTheDocument()
  })

  it('shows Close for an open issue and Reopen for a closed one', async () => {
    const { IssueActions } = await importSut()
    const { rerender } = render(
      <IssueActions cwd="/repo" issue={openIssue} onDeleted={vi.fn()} />
    )
    expect(screen.getByTestId('issue-action-close')).toBeInTheDocument()
    expect(screen.queryByTestId('issue-action-reopen')).toBeNull()

    rerender(
      <IssueActions cwd="/repo" issue={closedIssue} onDeleted={vi.fn()} />
    )
    expect(screen.getByTestId('issue-action-reopen')).toBeInTheDocument()
    expect(screen.queryByTestId('issue-action-close')).toBeNull()
  })

  it('closes with the typed reason', async () => {
    const { IssueActions } = await importSut()
    render(<IssueActions cwd="/repo" issue={openIssue} onDeleted={vi.fn()} />)

    fireEvent.click(screen.getByTestId('issue-action-close'))
    fireEvent.change(screen.getByTestId('issue-close-reason'), {
      target: { value: '  fixed in PR 12 ' },
    })
    fireEvent.click(screen.getByTestId('issue-close-confirm'))

    await waitFor(() => {
      expect(mockBdClose).toHaveBeenCalledWith(
        '/repo',
        'beads-42',
        'fixed in PR 12'
      )
    })
    await waitFor(() => {
      expect(screen.queryByTestId('issue-close-form')).toBeNull()
    })
  })

  it('merges the answer into the detail and leaves the list row to the watcher', async () => {
    const detail: Issue = {
      ...openIssue,
      description: 'Long text',
      dependencies: [{ dependency_id: 'beads-7', dependency_type: 'blocks' }],
    }
    // `bd close` answers the bare issue, without the dependency arrays.
    const { dependencies: _dependencies, ...bare } = detail
    const answer: Issue = { ...bare, status: 'closed' }
    mockBdClose.mockResolvedValue({ status: 'ok', data: answer })
    const qc = new QueryClient()
    const showKey = ['beads', 'show', '/repo', 'beads-42']
    seedWorkspaceRows('/repo', [toIssueRow(detail)])
    qc.setQueryData<Issue>(showKey, detail)
    const { IssueActions } = await importSut()
    render(
      <QueryClientProvider client={qc}>
        <IssueActions cwd="/repo" issue={detail} onDeleted={vi.fn()} />
      </QueryClientProvider>
    )

    fireEvent.click(screen.getByTestId('issue-action-close'))
    fireEvent.click(screen.getByTestId('issue-close-confirm'))

    await waitFor(() => {
      expect(qc.getQueryData<Issue>(showKey)).toEqual({
        ...detail,
        status: 'closed',
      })
    })
    // The list row is Rust's to send (the answer arrives as a batch).
    expect(getWorkspaceRows('/repo')).toEqual([toIssueRow(detail)])
  })

  it('closes without a reason when the field stays empty', async () => {
    const { IssueActions } = await importSut()
    render(<IssueActions cwd="/repo" issue={openIssue} onDeleted={vi.fn()} />)

    fireEvent.click(screen.getByTestId('issue-action-close'))
    fireEvent.click(screen.getByTestId('issue-close-confirm'))

    await waitFor(() => {
      expect(mockBdClose).toHaveBeenCalledWith('/repo', 'beads-42', null)
    })
  })

  it('shows the bd error when closing fails', async () => {
    mockBdClose.mockResolvedValue({
      status: 'error',
      error: {
        type: 'NonZeroExit',
        code: 1,
        stderr: 'cannot close blocked issue',
      },
    })
    const { IssueActions } = await importSut()
    render(<IssueActions cwd="/repo" issue={openIssue} onDeleted={vi.fn()} />)

    fireEvent.click(screen.getByTestId('issue-action-close'))
    fireEvent.click(screen.getByTestId('issue-close-confirm'))

    await waitFor(() => {
      expect(screen.getByTestId('issue-action-error').textContent).toContain(
        'cannot close blocked issue'
      )
    })
  })

  it('reopens a closed issue', async () => {
    const { IssueActions } = await importSut()
    render(<IssueActions cwd="/repo" issue={closedIssue} onDeleted={vi.fn()} />)

    fireEvent.click(screen.getByTestId('issue-action-reopen'))

    await waitFor(() => {
      expect(mockBdReopen).toHaveBeenCalledWith('/repo', 'beads-42')
    })
  })

  it('enables delete only after the issue id is typed', async () => {
    const onDeleted = vi.fn()
    const { IssueActions } = await importSut()
    render(<IssueActions cwd="/repo" issue={openIssue} onDeleted={onDeleted} />)

    chooseMoreItem('issue-action-delete')
    const confirm = screen.getByTestId(
      'issue-delete-confirm'
    ) as HTMLButtonElement
    expect(confirm.disabled).toBe(true)

    fireEvent.change(screen.getByTestId('issue-delete-confirm-input'), {
      target: { value: 'beads-4' },
    })
    expect(confirm.disabled).toBe(true)
    fireEvent.submit(screen.getByTestId('issue-delete-form'))
    expect(mockBdDelete).not.toHaveBeenCalled()

    fireEvent.change(screen.getByTestId('issue-delete-confirm-input'), {
      target: { value: 'beads-42' },
    })
    expect(confirm.disabled).toBe(false)
    fireEvent.click(confirm)

    await waitFor(() => {
      expect(mockBdDelete).toHaveBeenCalledWith('/repo', 'beads-42')
    })
    await waitFor(() => {
      expect(onDeleted).toHaveBeenCalledTimes(1)
    })
  })

  it('cancel closes the delete confirmation without deleting', async () => {
    const { IssueActions } = await importSut()
    render(<IssueActions cwd="/repo" issue={openIssue} onDeleted={vi.fn()} />)

    chooseMoreItem('issue-action-delete')
    fireEvent.click(screen.getByTestId('issue-delete-cancel'))

    expect(screen.queryByTestId('issue-delete-form')).toBeNull()
    expect(mockBdDelete).not.toHaveBeenCalled()
  })

  it('patches the issue the write started for after a switch (Collier-wrb)', async () => {
    let resolveClose: (value: unknown) => void = () => undefined
    mockBdClose.mockReturnValue(
      new Promise(resolve => {
        resolveClose = resolve
      })
    )
    const { IssueActions } = await importSut()
    const { rerender } = render(
      <IssueActions cwd="/repo" issue={openIssue} onDeleted={vi.fn()} />
    )
    fireEvent.click(screen.getByTestId('issue-action-close'))
    fireEvent.click(await screen.findByTestId('issue-close-confirm'))
    await waitFor(() => expect(mockBdClose).toHaveBeenCalled())

    // The user follows a dependency link while bd close runs.
    const other: Issue = { ...openIssue, id: 'beads-7', title: 'Other' }
    rerender(<IssueActions cwd="/repo" issue={other} onDeleted={vi.fn()} />)
    resolveClose({ status: 'ok', data: closedIssue })

    const { toast } = await import('sonner')
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith(
        expect.stringContaining('beads-42')
      )
    })
  })

  it('runs a claim requested from the command palette (Collier-0c0)', async () => {
    mockBdUpdate.mockResolvedValue({
      status: 'ok',
      data: { ...openIssue, status: 'in_progress' },
    })
    const { executeCommand } = await import('@/lib/commands')
    const { IssueActions } = await importSut()
    render(<IssueActions cwd="/repo" issue={openIssue} onDeleted={vi.fn()} />)

    await act(async () => {
      await executeCommand('claim-issue', {
        openPreferences: () => undefined,
        showToast: () => undefined,
      })
    })

    await waitFor(() => {
      expect(mockBdUpdate).toHaveBeenCalledWith(
        '/repo',
        'beads-42',
        {
          claim: true,
        },
        null
      )
    })
  })

  it('opens the close form from the palette command', async () => {
    const { executeCommand } = await import('@/lib/commands')
    const { IssueActions } = await importSut()
    render(<IssueActions cwd="/repo" issue={openIssue} onDeleted={vi.fn()} />)

    await act(async () => {
      await executeCommand('close-issue', {
        openPreferences: () => undefined,
        showToast: () => undefined,
      })
    })

    expect(screen.getByTestId('issue-close-form')).toBeInTheDocument()
    expect(mockBdClose).not.toHaveBeenCalled()
  })

  it('keeps delete and replace in the «More» menu', async () => {
    const { useUIStore } = await import('@/store/ui-store')
    const { IssueActions } = await importSut()
    render(<IssueActions cwd="/repo" issue={openIssue} onDeleted={vi.fn()} />)
    expect(screen.queryByTestId('issue-action-delete')).toBeNull()

    chooseMoreItem('issue-action-replace')
    expect(useUIStore.getState().issueActionRequest).toMatchObject({
      kind: 'replace',
      issueId: openIssue.id,
    })
  })
})
