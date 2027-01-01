import { describe, it, expect, beforeEach, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from '@/test/test-utils'
import { HumanAnswer } from './HumanAnswer'
import { clearHumanDrafts } from './human-drafts'

vi.mock('@/lib/tauri-bindings', () => ({
  commands: { bdHumanRespond: vi.fn(), bdHumanDismiss: vi.fn() },
}))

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
})
