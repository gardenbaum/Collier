/**
 * Shared layout constants of the issue list grid: the header row,
 * the body rows and the virtualizer all read them, so the columns
 * line up by construction.
 */
export const ROW_HEIGHT = 40
export const HEADER_HEIGHT = 32
// 5 overscan rows on each side of the viewport. Matches the previous
// manual-windowing constant so the existing test's `< 20` assertion
// still holds.
export const OVERSCAN = 5

// ponytail: the column order is the spec R1 contract — id, title,
// status, priority, type, assignee. The same template is used by the
// header row and every body row so the columns align by construction.
// Widths are tuned for a 1200px viewport: id + the 4 narrow columns
// sum to ~500px, leaving ~700px for the title column. The priority
// column is sized for its header (the cells only hold the priority
// number), the longest being "PRIORITÄT ⇅" (de); every header label additionally
// ellipsizes so a longer translation can never paint into its neighbour.
export const GRID_TEMPLATE = '128px minmax(0, 1fr) 130px 96px 96px 140px'
// M5 a11y: aria-colcount must match the number of columns in the
// grid. Counting the columns in `GRID_TEMPLATE` would mean parsing
// CSS at runtime; the integer constant is cheaper and obviously
// correct as long as `GRID_TEMPLATE` and `IssueRow`'s cell rendering
// stay in sync (verified by the unit test that walks every
// `role="columnheader"` and asserts `aria-colcount`).
export const COLUMN_COUNT = 6
