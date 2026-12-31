/**
 * Work-01 B: is the window wide enough for the detail beside the
 * table? Below `DETAIL_PANE_MIN_WINDOW` px the detail opens over the
 * table as before (a modal drawer).
 *
 * Tempo-01 7b: with the view split, the detail goes beside both
 * halves only from `SPLIT_DETAIL_MIN_WINDOW` px on.
 */
import { useSyncExternalStore } from 'react'

export const DETAIL_PANE_MIN_WINDOW = 1000
export const SPLIT_DETAIL_MIN_WINDOW = 1400

function media(px: number): MediaQueryList | null {
  return typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function'
    ? window.matchMedia(`(min-width: ${px}px)`)
    : null
}

function subscribe(px: number, onChange: () => void): () => void {
  const list = media(px)
  if (list === null) return () => undefined
  list.addEventListener('change', onChange)
  return () => list.removeEventListener('change', onChange)
}

/** Whether the window is at least `px` wide; defaults to yes. */
function useMinWidth(px: number): boolean {
  return useSyncExternalStore(
    onChange => subscribe(px, onChange),
    () => media(px)?.matches ?? true,
    () => true
  )
}

/** Non-React read for event handlers. Defaults to wide without matchMedia. */
export function isWideWindow(): boolean {
  return media(DETAIL_PANE_MIN_WINDOW)?.matches ?? true
}

export function useWideWindow(): boolean {
  return useMinWidth(DETAIL_PANE_MIN_WINDOW)
}

/** Is the window wide enough for two halves and the detail? */
export function useSplitWideWindow(): boolean {
  return useMinWidth(SPLIT_DETAIL_MIN_WINDOW)
}
