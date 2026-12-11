import { describe, it, expect, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    trace: vi.fn(),
  },
}))

import { useBeadsInvalidation } from './useBeadsInvalidation'

function renderWithClient(qc: QueryClient) {
  return renderHook(() => useBeadsInvalidation(), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    ),
  })
}

describe('useBeadsInvalidation', () => {
  it('refetches beads queries on window focus', async () => {
    const qc = new QueryClient()
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries')
    renderWithClient(qc)

    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['beads'] })
  })

  it('stops refetching on focus after unmount', async () => {
    const qc = new QueryClient()
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries')
    const { unmount } = renderWithClient(qc)

    unmount()
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })

    expect(invalidateSpy).not.toHaveBeenCalled()
  })
})
