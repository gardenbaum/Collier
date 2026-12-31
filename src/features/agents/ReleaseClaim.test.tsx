import { describe, it, expect, beforeEach, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from '@/test/test-utils'
import { ReleaseClaim } from './ReleaseClaim'

const { mockUnclaim, mockReclaim, mockToast } = vi.hoisted(() => ({
  mockUnclaim: vi.fn(),
  mockReclaim: vi.fn(),
  mockToast: { success: vi.fn(), info: vi.fn(), error: vi.fn() },
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: { bdUnclaim: mockUnclaim, bdReclaim: mockReclaim },
}))

vi.mock('sonner', () => ({ toast: mockToast }))

beforeEach(() => {
  vi.clearAllMocks()
})

const confirm = (id: string) => {
  fireEvent.click(screen.getByTestId(`agent-release-${id}`))
  fireEvent.click(screen.getByTestId(`agent-release-confirm-${id}`))
}

describe('ReleaseClaim', () => {
  it('releases a claim without a lease as a compare-and-swap', async () => {
    mockUnclaim.mockResolvedValue({ status: 'ok', data: {} })
    render(<ReleaseClaim cwd="/r" id="c-1" assignee="bot" lease="none" />)
    confirm('c-1')
    await waitFor(() =>
      expect(mockUnclaim).toHaveBeenCalledWith('/r', 'c-1', 'bot')
    )
    await waitFor(() => expect(mockToast.success).toHaveBeenCalled())
    expect(screen.getByTestId('agent-release-c-1')).toBeInTheDocument()
  })

  it('sends no assignee for unheld work', async () => {
    mockUnclaim.mockResolvedValue({ status: 'ok', data: {} })
    render(<ReleaseClaim cwd="/r" id="c-2" assignee="" lease="none" />)
    confirm('c-2')
    await waitFor(() =>
      expect(mockUnclaim).toHaveBeenCalledWith('/r', 'c-2', null)
    )
  })

  it('reclaims an expired lease and says when bd took nothing back', async () => {
    mockReclaim.mockResolvedValue({ status: 'ok', data: 0 })
    render(<ReleaseClaim cwd="/r" id="c-3" assignee="bot" lease="expired" />)
    expect(screen.getByTestId('agent-release-c-3')).toHaveTextContent('Reclaim')
    confirm('c-3')
    await waitFor(() => expect(mockReclaim).toHaveBeenCalledWith('/r', 'c-3'))
    await waitFor(() => expect(mockToast.info).toHaveBeenCalled())
  })

  it('shows bd errors and can be cancelled', async () => {
    mockReclaim.mockResolvedValue({
      status: 'error',
      error: { type: 'NonZeroExit', code: 1, stderr: 'boom', stdout: '' },
    })
    render(<ReleaseClaim cwd="/r" id="c-4" assignee="bot" lease="expired" />)
    fireEvent.click(screen.getByTestId('agent-release-c-4'))
    fireEvent.click(screen.getByTestId('agent-release-cancel-c-4'))
    expect(mockReclaim).not.toHaveBeenCalled()
    confirm('c-4')
    await waitFor(() => expect(mockToast.error).toHaveBeenCalled())
  })

  it('reports a failed release', async () => {
    mockUnclaim.mockResolvedValue({
      status: 'error',
      error: { type: 'NonZeroExit', code: 1, stderr: 'held', stdout: '' },
    })
    render(<ReleaseClaim cwd="/r" id="c-5" assignee="bot" lease="none" />)
    confirm('c-5')
    await waitFor(() => expect(mockToast.error).toHaveBeenCalled())
  })
})
