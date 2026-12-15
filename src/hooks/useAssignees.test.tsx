import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { useAssignees } from './useAssignees'

const { mockBdAssigneeListAll } = vi.hoisted(() => ({
  mockBdAssigneeListAll: vi.fn(),
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: { bdAssigneeListAll: mockBdAssigneeListAll },
}))

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  return { client, wrapper }
}

describe('useAssignees', () => {
  beforeEach(() => {
    mockBdAssigneeListAll.mockReset()
  })

  it('returns the assignees for the workspace under the shared key', async () => {
    const rows = [{ assignee: 'alice', count: 2 }]
    mockBdAssigneeListAll.mockResolvedValue({ status: 'ok', data: rows })
    const { client, wrapper } = setup()

    const { result } = renderHook(() => useAssignees('/repo'), { wrapper })

    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(result.current.data).toEqual(rows)
    expect(mockBdAssigneeListAll).toHaveBeenCalledWith('/repo')
    expect(client.getQueryData(['beads', 'assignees', '/repo'])).toEqual(rows)
  })

  it('surfaces the typed error when bd fails', async () => {
    const error = { type: 'CommandFailed', message: 'boom' }
    mockBdAssigneeListAll.mockResolvedValue({ status: 'error', error })
    const { wrapper } = setup()

    const { result } = renderHook(() => useAssignees('/repo'), { wrapper })

    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(result.current.error).toEqual(error)
  })
})
