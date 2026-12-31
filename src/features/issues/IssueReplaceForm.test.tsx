import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from '@/test/test-utils'
import type { Issue } from '@/lib/bindings'
import { useUIStore } from '@/store/ui-store'
import { IssueReplaceForm } from './IssueReplaceForm'

const { mockDuplicate, mockSupersede, mockToast } = vi.hoisted(() => ({
  mockDuplicate: vi.fn(),
  mockSupersede: vi.fn(),
  mockToast: { success: vi.fn(), info: vi.fn(), error: vi.fn() },
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: { bdMarkDuplicate: mockDuplicate, bdSupersede: mockSupersede },
}))

vi.mock('sonner', () => ({ toast: mockToast }))

const issue = (status = 'open') => ({ id: 'r-1', status }) as unknown as Issue

const openForm = (other: string) => {
  act(() => useUIStore.getState().requestIssueAction('replace', 'r-1'))
  fireEvent.change(screen.getByTestId('issue-replace-other'), {
    target: { value: other },
  })
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('IssueReplaceForm', () => {
  it('renders nothing for a closed issue', () => {
    render(<IssueReplaceForm cwd="/r" issue={issue('closed')} />)
    act(() => useUIStore.getState().requestIssueAction('replace', 'r-1'))
    expect(screen.queryByTestId('issue-replace-form')).toBeNull()
  })

  it('closes the issue as a duplicate', async () => {
    mockDuplicate.mockResolvedValue({ status: 'ok', data: null })
    render(<IssueReplaceForm cwd="/r" issue={issue()} />)
    openForm(' r-2 ')
    fireEvent.click(screen.getByTestId('issue-replace-confirm'))
    await waitFor(() =>
      expect(mockDuplicate).toHaveBeenCalledWith('/r', 'r-1', 'r-2')
    )
    await waitFor(() => expect(mockToast.success).toHaveBeenCalled())
    expect(screen.queryByTestId('issue-replace-form')).toBeNull()
  })

  it('supersedes the issue', async () => {
    mockSupersede.mockResolvedValue({ status: 'ok', data: null })
    render(<IssueReplaceForm cwd="/r" issue={issue()} />)
    openForm('r-3')
    fireEvent.change(screen.getByTestId('issue-replace-kind'), {
      target: { value: 'supersede' },
    })
    fireEvent.submit(screen.getByTestId('issue-replace-form'))
    await waitFor(() =>
      expect(mockSupersede).toHaveBeenCalledWith('/r', 'r-1', 'r-3')
    )
  })

  it('refuses an empty or self reference and can be cancelled', () => {
    render(<IssueReplaceForm cwd="/r" issue={issue()} />)
    openForm('r-1')
    expect(screen.getByTestId('issue-replace-confirm')).toBeDisabled()
    fireEvent.submit(screen.getByTestId('issue-replace-form'))
    expect(mockDuplicate).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('issue-replace-cancel'))
    expect(screen.queryByTestId('issue-replace-form')).toBeNull()
  })

  it('shows the bd error', async () => {
    mockDuplicate.mockResolvedValue({
      status: 'error',
      error: { type: 'NonZeroExit', code: 1, stderr: 'not found', stdout: '' },
    })
    render(<IssueReplaceForm cwd="/r" issue={issue()} />)
    openForm('r-9')
    fireEvent.click(screen.getByTestId('issue-replace-confirm'))
    expect(await screen.findByTestId('issue-replace-error')).toBeInTheDocument()
  })
})
