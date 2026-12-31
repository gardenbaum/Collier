import { useEffect, useState } from 'react'

/**
 * True once the element came within `margin` px of the visible area,
 * and from then on until `resetKey` changes (the next issue). Where
 * `IntersectionObserver` is missing (jsdom) it is true at once.
 *
 * The ref is a callback ref: a body that mounts later (a folded
 * section opened) starts the observer when its element appears.
 */
export function useNearViewport<T extends Element>(
  resetKey: string,
  margin = 300
) {
  const [element, ref] = useState<T | null>(null)
  const [nearKey, setNearKey] = useState<string | null>(null)
  const supported = typeof IntersectionObserver !== 'undefined'
  const near = !supported || nearKey === resetKey

  useEffect(() => {
    if (!supported || near || !element) return
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) setNearKey(resetKey)
      },
      { rootMargin: `${margin}px 0px` }
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [supported, near, element, resetKey, margin])

  return [ref, near] as const
}
