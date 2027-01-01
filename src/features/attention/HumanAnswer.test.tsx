import { describe, it, expect, beforeEach, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from '@/test/test-utils'
import { HumanAnswer } from './HumanAnswer'
import { clearHumanDrafts } from './human-drafts'

const { mockDismiss, mockToast } = vi.hoisted(() => ({
  mockDismiss: vi.fn(),
  mockToast: { success: vi.fn(), error: vi.fn() },
}))
vi.mock('@/lib/tauri-bindings', () => ({
  commands: { bdHumanRespond: vi.fn(), bdHumanDismiss: mockDismiss },
}))
vi.mock('sonner', () => ({ toast: mockToast }))

beforeEach(() => clearHumanDrafts())

describe('HumanAnswer drafts', () => {
  it('keeps an unsent answer when the row unmounts and mounts again', async () => {
    const user = userEvent.setup()
    const { unmount } = render(<HumanAnswer cwd="/r" id="h-1" row={null} />)
    await user.click(screen.getByTestId('human-respond-h-1'))
    await user.type(screen.getByTestId('human-text-h-1'), 'Half an answer')
    unmount()
    render(<HumanAnswer cwd="/r" id="h-1" row={null} />)
    expect(screen.getByTestId('human-text-h-1')).toHaveValue('Half an answer')
  })

  it('forgets the draft on cancel and keeps workspaces apart', async () => {
    const user = userEvent.setup()
    const { unmount } = render(<HumanAnswer cwd="/r" id="h-1" row={null} />)
    await user.click(screen.getByTestId('human-respond-h-1'))
    await user.type(screen.getByTestId('human-text-h-1'), 'x')
    unmount()
    const other = render(<HumanAnswer cwd="/other" id="h-1" row={null} />)
    expect(screen.getByTestId('human-respond-h-1')).toBeInTheDocument()
    other.unmount()
    render(<HumanAnswer cwd="/r" id="h-1" row={null} />)
    await user.click(screen.getByTestId('human-cancel-h-1'))
    expect(screen.getByTestId('human-respond-h-1')).toBeInTheDocument()
  })

  it('sends a dismissal with its reason and keeps the form when bd refuses', async () => {
    mockDismiss.mockResolvedValue({
      status: 'error',
      error: { type: 'InvalidInput', message: 'no such question' },
    })
    const user = userEvent.setup()
    render(<HumanAnswer cwd="/r" id="h-2" row={null} />)
    await user.click(screen.getByTestId('human-dismiss-h-2'))
    await user.type(screen.getByTestId('human-text-h-2'), 'obsolete')
    await user.click(screen.getByTestId('human-submit-h-2'))
    expect(mockDismiss).toHaveBeenCalledWith('/r', 'h-2', 'obsolete')
    await vi.waitFor(() => expect(mockToast.error).toHaveBeenCalled())
    expect(screen.getByTestId('human-text-h-2')).toHaveValue('obsolete')
  })
})
