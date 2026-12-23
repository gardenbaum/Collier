import { describe, it, expect, beforeEach, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from '@/test/test-utils'
import type { Issue } from '@/lib/bindings'
import { useWorkspaceStore } from '@/store/workspace-store'
import { idPrefix } from '@/hooks/useIssueHygiene'
import { IssueRenameId } from './IssueRenameId'
import { IssueLintHint } from './IssueLintHint'

const { cmd, mockToast } = vi.hoisted(() => ({
  cmd: { bdRename: vi.fn(), bdLint: vi.fn() },
  mockToast: { success: vi.fn(), info: vi.fn(), error: vi.fn() },
}))
vi.mock('@/lib/tauri-bindings', () => ({ commands: cmd }))
vi.mock('sonner', () => ({ toast: mockToast }))

const issue = (over: Partial<Issue> = {}) =>
  ({
    id: 'fx-32z',
    title: 'Login',
    status: 'open',
    priority: 'P2',
    issue_type: 'task',
    created_at: '2026-12-23T08:00:00Z',
    updated_at: '2026-12-23T09:00:00Z',
    ...over,
  }) as Issue

beforeEach(() => {
  vi.clearAllMocks()
})

describe('IssueRenameId', () => {
  it('renames within the prefix and opens the new ID', async () => {
    cmd.bdRename.mockResolvedValue({ status: 'ok', data: null })
    useWorkspaceStore.setState({ repoPath: '/r', selectedIssueId: 'fx-32z' })
    render(<IssueRenameId cwd="/r" issueId="fx-32z" />)
    fireEvent.click(screen.getByTestId('issue-rename-open'))
    const input = screen.getByTestId('issue-rename-input')
    const save = screen.getByTestId('issue-rename-save')
    expect(save).toBeDisabled()
    fireEvent.change(input, { target: { value: 'xx-login' } })
    expect(save).toBeDisabled()
    fireEvent.change(input, { target: { value: 'fx-a b' } })
    expect(save).toBeDisabled()
    fireEvent.change(input, { target: { value: ' fx-login ' } })
    fireEvent.click(save)
    await waitFor(() =>
      expect(cmd.bdRename).toHaveBeenCalledWith('/r', 'fx-32z', 'fx-login')
    )
    await waitFor(() =>
      expect(useWorkspaceStore.getState().selectedIssueId).toBe('fx-login')
    )
    expect(mockToast.success).toHaveBeenCalledWith('fx-32z renamed to fx-login')
    expect(screen.queryByTestId('issue-rename-form')).toBeNull()
  })

  it('does not follow the rename after a workspace switch', async () => {
    let finish: (v: unknown) => void = () => undefined
    cmd.bdRename.mockReturnValue(new Promise(r => (finish = r)))
    useWorkspaceStore.setState({ repoPath: '/r', selectedIssueId: 'fx-32z' })
    render(<IssueRenameId cwd="/r" issueId="fx-32z" />)
    fireEvent.click(screen.getByTestId('issue-rename-open'))
    fireEvent.change(screen.getByTestId('issue-rename-input'), {
      target: { value: 'fx-login' },
    })
    fireEvent.click(screen.getByTestId('issue-rename-save'))
    await waitFor(() => expect(cmd.bdRename).toHaveBeenCalled())
    useWorkspaceStore.setState({ repoPath: '/other', selectedIssueId: null })
    finish({ status: 'ok', data: null })
    await waitFor(() => expect(mockToast.success).toHaveBeenCalled())
    expect(useWorkspaceStore.getState().selectedIssueId).toBeNull()
  })

  it('shows bd refusing an existing ID and can be cancelled', async () => {
    cmd.bdRename.mockResolvedValue({
      status: 'error',
      error: {
        type: 'NonZeroExit',
        code: 1,
        stderr: 'issue fx-752 already exists',
        stdout: '',
      },
    })
    render(<IssueRenameId cwd="/r" issueId="fx-32z" />)
    fireEvent.click(screen.getByTestId('issue-rename-open'))
    fireEvent.change(screen.getByTestId('issue-rename-input'), {
      target: { value: 'fx-752' },
    })
    fireEvent.click(screen.getByTestId('issue-rename-save'))
    expect(await screen.findByTestId('issue-rename-error')).toHaveTextContent(
      'already exists'
    )
    fireEvent.click(screen.getByTestId('issue-rename-cancel'))
    expect(screen.queryByTestId('issue-rename-form')).toBeNull()
  })

  it('offers nothing for an ID without prefix', () => {
    render(<IssueRenameId cwd="/r" issueId="nodash" />)
    expect(screen.queryByTestId('issue-rename-open')).toBeNull()
    expect(idPrefix('fx-mol-1')).toBe('fx-')
  })
})

describe('IssueLintHint', () => {
  it('lists the missing sections of open issues', async () => {
    cmd.bdLint.mockResolvedValue({
      status: 'ok',
      data: ['Acceptance Criteria'],
    })
    render(<IssueLintHint cwd="/r" issue={issue()} />)
    expect(await screen.findByTestId('issue-lint-hint')).toHaveTextContent(
      'Acceptance Criteria'
    )
    expect(cmd.bdLint).toHaveBeenCalledWith('/r', 'fx-32z')
  })

  it('stays quiet for closed issues and when nothing is missing', async () => {
    cmd.bdLint.mockResolvedValue({ status: 'ok', data: [] })
    render(<IssueLintHint cwd="/r" issue={issue({ status: 'closed' })} />)
    expect(cmd.bdLint).not.toHaveBeenCalled()
    render(<IssueLintHint cwd="/r" issue={issue({ id: 'fx-2' })} />)
    await waitFor(() => expect(cmd.bdLint).toHaveBeenCalledWith('/r', 'fx-2'))
    expect(screen.queryByTestId('issue-lint-hint')).toBeNull()
  })

  it('stays quiet when bd lint fails', async () => {
    cmd.bdLint.mockResolvedValue({
      status: 'error',
      error: { type: 'NonZeroExit', code: 1, stderr: 'x', stdout: '' },
    })
    render(<IssueLintHint cwd="/r" issue={issue({ id: 'fx-3' })} />)
    await waitFor(() => expect(cmd.bdLint).toHaveBeenCalled())
    expect(screen.queryByTestId('issue-lint-hint')).toBeNull()
  })
})
