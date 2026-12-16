import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from '@/test/test-utils'
import { CopyIssueLink } from './CopyIssueLink'

const { mockWriteText, mockToast, mockLogger } = vi.hoisted(() => ({
  mockWriteText: vi.fn(),
  mockToast: { success: vi.fn(), error: vi.fn() },
  mockLogger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({
  writeText: mockWriteText,
}))
vi.mock('sonner', () => ({ toast: mockToast }))
vi.mock('@/lib/logger', () => ({ logger: mockLogger }))

describe('CopyIssueLink', () => {
  beforeEach(() => vi.clearAllMocks())

  it('copies the link with the workspace path', async () => {
    mockWriteText.mockResolvedValue(undefined)
    render(<CopyIssueLink cwd="/home/f/repo" issueId="x-1" />)
    await userEvent.click(screen.getByTestId('issue-detail-copy-link'))
    await waitFor(() =>
      expect(mockWriteText).toHaveBeenCalledWith(
        'collier://issue/x-1?repo=%2Fhome%2Ff%2Frepo'
      )
    )
    expect(mockToast.success).toHaveBeenCalled()
  })

  it('reports a clipboard failure', async () => {
    mockWriteText.mockRejectedValue(new Error('denied'))
    render(<CopyIssueLink cwd="/r" issueId="x-1" />)
    await userEvent.click(screen.getByTestId('issue-detail-copy-link'))
    await waitFor(() => expect(mockToast.error).toHaveBeenCalled())
    expect(mockLogger.error).toHaveBeenCalled()
  })
})
