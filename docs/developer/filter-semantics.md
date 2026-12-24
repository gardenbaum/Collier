# Filter semantics

Collier filters issues locally in TypeScript. A filter or sort change never starts a
bd process and never crosses IPC. This page records the rules, where they are tested,
and why the filter stays in the frontend (Collier-Native-01, E06).

## Where filtering happens

| Layer                                      | What it does                                                                                                                                                                          |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `useBeadList` (TanStack)                   | Holds the one unfiltered dataset per workspace (`bd_list(cwd, {})`), kept current by watcher batches.                                                                                 |
| `filterIssues` (`src/lib/issue-filter.ts`) | The single filter for the list, the board and saved views. Returns the input array when nothing is selected.                                                                          |
| `buildBoard` (`src/lib/board.ts`)          | Groups the already filtered rows into lanes and columns. It never filters on its own.                                                                                                 |
| `ListFilters` (Rust)                       | Only for direct `bd_list` callers: single values go to bd as flags, multi-value priority, type and assignee are post-filtered by `ListFilters::matches`. No view uses it for filters. |

## Rules

- Dimensions combine with AND. Within a dimension, values combine with OR, except labels.
- Labels combine with AND: an issue must carry every selected label.
- Priority is the number `0`..`4` everywhere: in bd's output, over IPC and in the stores. The
  old `"P0"` spelling is refused; persisted filters and saved views are migrated once.
- Labels and assignees are case-sensitive, like bd (`ui` is not `UI`, `ada` is not `Ada`).
- An assignee filter never matches an unassigned issue.
- Status is free text, so custom statuses (for example `review`) filter like the built-in ones.
- No selection keeps every issue, closed ones included. "Hide closed" and focus are separate local toggles.

## Tests

- `src/test/fixtures/filter-parity.json` holds the issues and cases.
- `src/lib/filter-parity.test.ts` checks every case for `filterIssues` and checks that the
  board holds exactly the list's ids.
- `bindings::types` tests (`filter_parity_fixture_matches_the_frontend_cases`) load the same
  fixture in Rust and run
  every priority, type and assignee case through `ListFilters::matches`. Status and labels are
  bd's job on that path.
- `IssueListView.test.tsx` ("filter and sort changes start no bd process") changes priority,
  status, type and sort with fresh data and asserts no further `bd_list` call.

## Cost

Measured in Vitest on 10,000 generated issues, four dimensions selected, filter plus board
build (2026-12-17, cloud container):

| Step                | p50    | p95    |
| ------------------- | ------ | ------ |
| filter + board, 10k | 1.1 ms | 2.5 ms |

The test fails above 100 ms p95. For comparison, one `bd list --all` read of 1,200 issues
takes about 430 ms (see [performance reference](performance-reference.md)), so a filter
round trip through Rust and bd would cost two orders of magnitude more than filtering locally.

## Decision

Filtering stays in TypeScript. Rust owns the dataset, the diffs and the facet counts
(`bd_facets`, see [watcher batches](watcher-batches.md)); the frontend applies the selection on
data it already holds. A new filter dimension goes into `filterIssues` and the fixture, plus
`ListFilters::matches` only if a direct `bd_list` caller needs it.
