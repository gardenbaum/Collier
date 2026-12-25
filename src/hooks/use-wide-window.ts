/**
 * Work-01 B: is the window wide enough for the detail beside the
 * table? Below `DETAIL_PANE_MIN_WINDOW` px the detail opens over the
 * table as before (a modal drawer).
 */
import { useSyncExternalStore } from 'react'

export const DETAIL_PANE_MIN_WINDOW = 1000

const QUERY = `(min-width: ${DETAIL_PANE_MIN_WINDOW}px)`

function media(): MediaQueryList | null {
  return typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function'
    ? window.matchMedia(QUERY)
    : null
}

/** Non-React read for event handlers. Defaults to wide without matchMedia. */
export function isWideWindow(): boolean {
  return media()?.matches ?? true
}

function subscribe(onChange: () => void): () => void {
  const list = media()
  if (list === null) return () => undefined
  list.addEventListener('change', onChange)
  return () => list.removeEventListener('change', onChange)
}

export function useWideWindow(): boolean {
  return useSyncExternalStore(subscribe, isWideWindow, () => true)
}
