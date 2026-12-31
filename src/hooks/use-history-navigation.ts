/**
 * Back and forward through the navigation history (Work-01 D).
 *
 *   - Cmd+[ / Cmd+] (macOS; Ctrl elsewhere). Matched by the physical
 *     key (`code` BracketLeft/BracketRight), so it works on layouts
 *     where those keys type ü and ¨ (Swiss German).
 *   - Alt+← / Alt+→ (Windows and Linux convention; anywhere but in
 *     a text field, where Alt+arrow moves by word on macOS).
 *   - The mouse's back and forward buttons.
 *
 * The history itself is `history-store.ts`.
 */
import { useEffect } from 'react'
import { navigateHistory } from '@/store/history-store'

function isTextField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  return target.tagName === 'INPUT' || target.tagName === 'TEXTAREA'
}

/**
 * A control that uses Alt+←/→ itself (a board card moves to the
 * next column) marks itself with `data-owns-alt-arrows`.
 */
function ownsAltArrows(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest('[data-owns-alt-arrows]') !== null
  )
}

/** The history step a key press asks for, if any. */
export function historyStepOf(event: KeyboardEvent): -1 | 1 | null {
  if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey) {
    if (event.code === 'BracketLeft') return -1
    if (event.code === 'BracketRight') return 1
  }
  if (event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
    if (isTextField(event.target) || ownsAltArrows(event.target)) return null
    if (event.key === 'ArrowLeft') return -1
    if (event.key === 'ArrowRight') return 1
  }
  return null
}

export function useHistoryNavigation(): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // A control that owns the chord (Alt+←/→ moves a board card)
      // handled it already.
      if (event.defaultPrevented) return
      const delta = historyStepOf(event)
      if (delta === null) return
      event.preventDefault()
      navigateHistory(delta)
    }
    // Mouse buttons 3 and 4 are "back" and "forward".
    const onMouseUp = (event: MouseEvent) => {
      if (event.button !== 3 && event.button !== 4) return
      event.preventDefault()
      navigateHistory(event.button === 3 ? -1 : 1)
    }
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('mouseup', onMouseUp)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('mouseup', onMouseUp)
    }
  }, [])
}
