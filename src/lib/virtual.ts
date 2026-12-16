/**
 * Helpers shared by the virtualized lists and the board
 * (Collier-Native-01, Epic E).
 *
 * jsdom and hidden containers have no layout: their scroll area
 * reports a height of 0 and every row measures 0 px. Left alone the
 * virtualizer would then mount nothing (empty viewport) or everything
 * (zero-height rows). These wrappers keep a sensible window instead.
 */
import {
  measureElement,
  observeElementRect,
  type Virtualizer,
} from '@tanstack/react-virtual'

/** Viewport assumed while a scroll area has no layout yet. */
export const FALLBACK_VIEWPORT_PX = 800

interface Rect {
  width: number
  height: number
}

/** `observeElementRect` that reports a fallback height for 0-px areas. */
export function observeRectWithFallback<TItem extends Element>(
  instance: Virtualizer<HTMLDivElement, TItem>,
  cb: (rect: Rect) => void
) {
  return observeElementRect(instance, rect =>
    cb(
      rect.height > 0
        ? rect
        : { width: rect.width, height: FALLBACK_VIEWPORT_PX }
    )
  )
}

/** `measureElement` that falls back to `estimate(index)` for 0-px rows. */
export function measureOr<TItem extends Element>(
  estimate: (index: number) => number
) {
  return (
    element: TItem,
    entry: ResizeObserverEntry | undefined,
    instance: Virtualizer<HTMLDivElement, TItem>
  ): number =>
    measureElement(element, entry, instance) ||
    estimate(instance.indexFromElement(element))
}
