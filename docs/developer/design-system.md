# Design system

Collier's look comes from a small set of tokens in
`src/theme-variables.css` (colours, radius, type scale) and the shadcn
primitives in `src/components/ui/`. Views compose those; they don't
invent sizes or colours.

## Type scale

| Class      | Size  | Use                                                        |
| ---------- | ----- | ---------------------------------------------------------- |
| `text-3xs` | 10 px | Counters, axis ticks, tiny badges                          |
| `text-2xs` | 11 px | Meta lines, captions, timestamps, column headers           |
| `text-xs`  | 12 px | Secondary text, hints under a control, dense lists         |
| `text-ui`  | 13 px | Body text, section titles (`font-semibold`), small buttons |
| `text-sm`  | 14 px | View titles, prominent labels, default buttons, inputs     |
| `text-lg`+ | 18 px | Numbers on report and status cards                         |

All of them use line height 1.5. Arbitrary sizes (`text-[12px]`) are
refused by the ast-grep rule `no-arbitrary-text-size`; the one
exception is the 9 px workspace badge in `WorkspaceRail`.
`cn()` (tailwind-merge) knows `3xs`, `2xs` and `ui`, so a size passed in
`className` replaces the component's own.

## Colour

Use the CSS variables, never hex values in components:
`--foreground`, `--muted-foreground` (secondary text), `--primary`
(actions, selection), `--danger` / `--warning` / `--success` (states),
`--border`, `--secondary` (subtle surfaces). Text tokens keep at least
4.5:1 contrast on `--background`, `--card` and `--secondary` in both
themes (`design-tokens.test.ts`).

## Sections and buttons

- A section inside a view is a bordered card:
  `rounded-[var(--radius)] border border-[color:var(--border)] p-3`,
  title `text-ui font-semibold`, a one-line hint below in `text-xs`
  muted.
- Buttons inside sections, toolbars and rows are `size="sm"` (28 px,
  13 px text). `default` (36 px) is for dialogs and the main action of a
  view. Every button has the same radius as inputs and cards.
- Sentence case for titles, labels and buttons («Create merge slot»,
  not «Create Merge Slot»).

## Loading, empty and error states

Every view that reads from bd shows the same three states, from `src/components/atoms`:

| State       | Component     | Notes                                                                                                                                                                        |
| ----------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Loading     | `LoadingRows` | `role="status"` named «Loading…», pulses only without reduced motion. Keep the view's `aria-busy` as well.                                                                   |
| Empty       | `EmptyState`  | Icon, title, one sentence on what would fill the view, optional call to action.                                                                                              |
| Read failed | `ErrorNotice` | `role="alert"`, red outlined box with the `formatBdError` text. Pass `onRetry={() => void query.refetch()}` and `retrying={query.isFetching}` when the read can be repeated. |

Show exactly one of them at a time. A failed action inside a form (save, add, remove) stays a short inline message next to the control; `ErrorNotice` is for a view or panel that could not load. Colours come from `--danger`, `--danger-muted` and `--danger-border`.

## Keyboard shortcuts

Every shortcut is listed once in `src/lib/shortcuts.ts` (`SHORTCUTS`)
with platform-neutral keys (`Mod+Shift+O`). Show keys with
`useShortcutLabel(id)` or `useFormatKeys()`, never with a literal ⌘: on
Windows and Linux they read `Ctrl+Shift+O`. A palette command's
`shortcut` uses the same notation, and `shortcuts.test.ts` checks that
each one is in the catalog. Add a new key to the handler and to
`SHORTCUTS`; the overview (`?`) picks it up.

## Checking

- `bun run ast:lint` enforces the type scale.
