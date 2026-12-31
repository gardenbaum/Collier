/**
 * Row navigator — the active list's rows in data order (Work-01 B).
 *
 * The keyboard hook used to walk the mounted DOM rows. A virtual list
 * mounts only a window of rows, so the cursor stopped at the edge of
 * that window. A list view that knows its whole order registers a
 * navigator: the hook then moves through every row, and the list
 * scrolls the target row into view and focuses it.
 *
 * Only one navigator is active: the most recently registered one
 * (there is one list on screen at a time). Unregistering restores
 * nothing; views without a navigator fall back to the DOM walk.
 */
export interface RowNavigator {
  /** Row ids in display order (issues only, no group headers). */
  ids: () => readonly string[]
  /** Scroll `id` into view and give it keyboard focus. */
  reveal: (id: string) => void
}

let active: RowNavigator | null = null

/** Register `navigator`; returns the function that unregisters it. */
export function registerRowNavigator(navigator: RowNavigator): () => void {
  active = navigator
  return () => {
    if (active === navigator) active = null
  }
}

export function activeRowNavigator(): RowNavigator | null {
  return active
}

/**
 * The id `direction` rows away from `current` in `ids`. With no
 * current row (or one not in the list) the first row (forward) or
 * the last row (backward). `null` for an empty list; the same id at
 * either end.
 */
export function stepRow(
  ids: readonly string[],
  current: string | null,
  direction: 1 | -1
): string | null {
  if (ids.length === 0) return null
  const index = current === null ? -1 : ids.indexOf(current)
  if (index === -1) {
    return (direction === 1 ? ids[0] : ids[ids.length - 1]) ?? null
  }
  const next = Math.min(ids.length - 1, Math.max(0, index + direction))
  return ids[next] ?? null
}
