import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useMinuteClock } from './useClock'

afterEach(() => {
  vi.useRealTimers()
})

describe('useMinuteClock', () => {
  it('ticks once a minute and stops when nobody listens', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-20T12:00:00Z'))
    const a = renderHook(() => useMinuteClock())
    const b = renderHook(() => useMinuteClock())
    const start = a.result.current
    act(() => {
      vi.advanceTimersByTime(60_000)
    })
    expect(a.result.current - start).toBe(60_000)
    expect(b.result.current).toBe(a.result.current)
    a.unmount()
    b.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})
