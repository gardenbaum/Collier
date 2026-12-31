import { describe, it, expect, vi, afterEach } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import {
  DETAIL_PANE_MIN_WINDOW,
  isWideWindow,
  SPLIT_DETAIL_MIN_WINDOW,
  useSplitWideWindow,
  useWideWindow,
} from './use-wide-window'

function mockMedia(matches: boolean) {
  const listeners = new Set<() => void>()
  const list = {
    matches,
    addEventListener: (_: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
  }
  const spy = vi
    .spyOn(window, 'matchMedia')
    .mockImplementation(() => list as unknown as MediaQueryList)
  return { list, listeners, spy }
}

describe('use-wide-window', () => {
  afterEach(() => vi.restoreAllMocks())

  it('asks for the pane breakpoint', () => {
    const { spy } = mockMedia(true)
    expect(isWideWindow()).toBe(true)
    expect(spy).toHaveBeenCalledWith(`(min-width: ${DETAIL_PANE_MIN_WINDOW}px)`)
  })

  it('follows media changes and unsubscribes on unmount', () => {
    const { list, listeners } = mockMedia(false)
    const { result, unmount } = renderHook(() => useWideWindow())
    expect(result.current).toBe(false)

    act(() => {
      list.matches = true
      for (const fn of listeners) fn()
    })
    expect(result.current).toBe(true)

    unmount()
    expect(listeners.size).toBe(0)
  })

  it('defaults to wide without matchMedia', () => {
    const original = window.matchMedia
    // @ts-expect-error -- simulate an environment without matchMedia
    delete window.matchMedia
    try {
      expect(isWideWindow()).toBe(true)
      const { result } = renderHook(() => useWideWindow())
      expect(result.current).toBe(true)
    } finally {
      window.matchMedia = original
    }
  })
})

describe('useSplitWideWindow (Tempo-01 7b)', () => {
  afterEach(() => vi.restoreAllMocks())

  it('asks for the split breakpoint', () => {
    const { spy } = mockMedia(false)
    const { result } = renderHook(() => useSplitWideWindow())
    expect(result.current).toBe(false)
    expect(spy).toHaveBeenCalledWith(
      `(min-width: ${SPLIT_DETAIL_MIN_WINDOW}px)`
    )
  })
})
