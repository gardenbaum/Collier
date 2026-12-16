# Virtual lists and board (Collier-Native-01, Epic E)

Every view that can grow past a few hundred rows mounts only the visible
window plus overscan. React keeps the display; the data and its grouping come
from the existing queries (and from Rust where it already decides, e.g. the
agent overview of D04).

## Building blocks

| Piece                                  | Where                                  | Use                                                                                                                                                                  |
| -------------------------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VirtualRows`                          | `src/components/atoms/VirtualRows.tsx` | Mixed rows (group headers and entries) in one measured, virtualized column. `holdReadingPoint` keeps the row under the reader in place when newer rows arrive above. |
| `observeRectWithFallback`, `measureOr` | `src/lib/virtual.ts`                   | A scroll area or row without layout (jsdom, hidden pane) reports a fallback size instead of 0, so the window neither collapses nor mounts everything.                |
| Board columns and lanes                | `IssueBoardView.tsx`                   | One virtualizer per column (cards, measured, max. 640 px tall) and one for the lanes of a grouping.                                                                  |
| Ready / Blocked                        | `StatusListView.tsx`                   | One virtualizer, rows carry `aria-posinset` / `aria-setsize` of the whole result.                                                                                    |

## Rules

- Keys are issue ids (or group keys), never indexes.
- Counters (column header, day header, agent header, heading of Ready/Blocked)
  always count the whole result, mounted or not.
- Keyboard: a card moved with Alt+←/→ is scrolled into view in its new column
  before it gets the focus; the same holds after a rollback. In Ready/Blocked
  the keyboard cursor is scrolled into view when it moves (j/k walk the mounted
  rows), and when the selected issue leaves the result the cursor moves to the
  row that took its place. A data refresh alone never scrolls.
- Activity: at the top new entries appear; further down the reading point
  stays (`anchorTo: 'end'` while scrolled).

## Mounted rows, before and after

Measured with the Vitest fixtures (jsdom, fallback viewport 800 px) and the
1200-issue E2E fixture.

| View              | Data                 | Before                          | After                     |
| ----------------- | -------------------- | ------------------------------- | ------------------------- |
| Board, one column | 501 cards            | 100 cards, the rest unreachable | < 40 cards, all reachable |
| Board, grouped    | 300 lanes            | 300 lanes × all columns         | < 10 lanes                |
| Ready / Blocked   | 1200 rows            | 1200 rows                       | < 100 rows (≈ 30)         |
| Agents            | 1 agent, 1000 claims | 1000 rows                       | < 80 rows                 |
| Activity          | 300 entries          | 300 rows + day headers          | < 80 rows                 |
| Needs you         | any                  | all rows                        | window only               |

## Testing in jsdom

jsdom has no layout. Tests drive the virtualizer by defining `scrollTop` (and,
for programmatic scrolls, `scrollHeight`) on the scroll element and firing a
`scroll` event; see `VirtualRows.test.tsx` and `IssueBoardView.test.tsx`. The
E2E spec `m6-perf-large-backlog.spec.ts` scrolls the board and Ready/Blocked to
their last row in the real app.
