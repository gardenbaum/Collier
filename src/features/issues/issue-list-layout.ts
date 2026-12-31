/**
 * Shared layout constants of the issue list grid. Column widths,
 * order and the row height (density) are configurable and live in
 * `src/lib/table-columns.ts`; the header row and every body row use
 * the same `fitColumns` template, so the columns line up by construction.
 */
export const HEADER_HEIGHT = 32
// 5 overscan rows on each side of the viewport. Matches the previous
// manual-windowing constant so the existing test's `< 20` assertion
// still holds.
export const OVERSCAN = 5
