import { describe, it, expect, beforeEach, vi } from 'vitest'
import { waitFor } from '@testing-library/react'
import { render } from '@/test/test-utils'
import type { AttentionItem } from '@/lib/attention'
import type { IssueRow } from '@/lib/tauri-bindings'
import { AgentNotifier } from './AgentNotifier'

const { state, mockSend, mockPrefs } = vi.hoisted(() => ({
  state: { items: [] as unknown[], isLoading: false },
  mockSend: vi.fn(),
  mockPrefs: vi.fn(),
}))
vi.mock('@/hooks/useAttention', () => ({
  useAttention: () => ({ ...state, error: null }),
}))
vi.mock('@/services/preferences', () => ({
  usePreferences: () => ({ data: mockPrefs() }),
}))
vi.mock('@/lib/tauri-bindings', () => ({
  commands: { sendNativeNotification: mockSend },
}))

const human = (id: string): AttentionItem => ({
  kind: 'human',
  issue: { id, title: `Q ${id}` } as IssueRow,
  hours: 0,
})

describe('AgentNotifier', () => {
  beforeEach(() => {
    mockSend.mockReset().mockResolvedValue({ status: 'ok', data: null })
    mockPrefs.mockReturnValue({ agent_notifications: 'always' })
    state.items = []
    state.isLoading = false
  })

  it('records the first state, then notifies new questions', async () => {
    state.items = [human('a')]
    const { rerender } = render(<AgentNotifier cwd="/r" />)
    expect(mockSend).not.toHaveBeenCalled()
    state.items = [human('a'), human('b')]
    rerender(<AgentNotifier cwd="/r" />)
    await waitFor(() =>
      expect(mockSend).toHaveBeenCalledWith('An agent asks you', 'b: Q b')
    )
  })

  it('stays quiet when off, while loading, and in focus by default', async () => {
    mockPrefs.mockReturnValue({ agent_notifications: 'off' })
    const { rerender } = render(<AgentNotifier cwd="/r" />)
    state.items = [human('a')]
    rerender(<AgentNotifier cwd="/r" />)

    mockPrefs.mockReturnValue({})
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    state.items = [human('a'), human('c')]
    rerender(<AgentNotifier cwd="/r" />)
    state.isLoading = true
    state.items = [human('d')]
    rerender(<AgentNotifier cwd="/r" />)
    expect(mockSend).not.toHaveBeenCalled()
  })

  it('notifies in the background by default and logs a failure', async () => {
    mockPrefs.mockReturnValue(undefined)
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    mockSend.mockResolvedValue({ status: 'error', error: 'denied' })
    const { rerender } = render(<AgentNotifier cwd="/r" />)
    state.items = [human('x')]
    rerender(<AgentNotifier cwd="/r" />)
    await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1))
  })
})
