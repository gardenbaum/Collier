import { useEffect, useState } from 'react'

/**
 * The content width of an element in px, kept current by a
 * `ResizeObserver`; 0 until measured or where the observer is missing
 * (jsdom). The ref is a callback ref, so an element that mounts later
 * is measured once it appears.
 */
export function useElementWidth<T extends Element>() {
  const [element, ref] = useState<T | null>(null)
  const [width, setWidth] = useState(0)

  useEffect(() => {
    if (!element || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(entries => {
      for (const entry of entries) setWidth(entry.contentRect.width)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [element])

  return [ref, width] as const
}
