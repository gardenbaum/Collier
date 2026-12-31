# Keyboard Shortcuts

Collier is meant to be used from the keyboard (Work-01). Shortcuts are plain
DOM `keydown` listeners on `document`, one hook per concern, mounted once per
main window. The user-facing list is in `docs/userguide/userguide.md`; this
page says where each shortcut lives and the rules for adding one.

## Where the shortcuts live

| Hook                                   | Mounted in                                       | Keys                                                                                                                                |
| -------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `src/hooks/use-keyboard-shortcuts.ts`  | `MainWindow` (via `useMainWindowEventListeners`) | Cmd/Ctrl+, · Cmd/Ctrl+B · Cmd/Ctrl+. · Cmd/Ctrl+\ · Cmd/Ctrl+Alt+←/→ · Cmd/Ctrl+O · Cmd/Ctrl+Shift+O · Cmd/Ctrl+Shift+1…5 · Alt+1…9 |
| `src/hooks/use-keyboard-navigation.ts` | `MainWindowContent`                              | j/k, ↑/↓, Enter, Escape, F6, `/`, h/l, `s`                                                                                          |
| `src/hooks/use-history-navigation.ts`  | `MainWindowContent`                              | Cmd/Ctrl+[ and ], Alt+← / Alt+→, mouse buttons 3 and 4                                                                              |
| `src/hooks/useIssueTabs.ts`            | `MainWindowContent`                              | Ctrl+Tab, Cmd/Ctrl+W, Cmd/Ctrl+Shift+T, Cmd/Ctrl+1…9, Cmd/Ctrl+Enter; Cmd/Ctrl+click, middle click, double click                    |
| `src/components/command-palette/`      | `MainWindow`                                     | Cmd/Ctrl+K                                                                                                                          |
| Component-level `onKeyDown`            | the component                                    | Area tablist (arrows, Home, End), saved filters (F2, Alt+↑/↓, Delete), board cards (Alt+←/→), column resize (←/→)                   |

Native menu accelerators are in `src/lib/menu.ts` (see [Menus](./menus.md)).

## Rules

- **Read state with `getState()`** inside handlers, never from a hook's
  closure. See [State Management](./state-management.md#the-getstate-pattern).
- **Match the physical key for punctuation and digits with Shift.**
  `event.key` depends on the layout: on a Swiss keyboard `[` is `ü`, and
  Shift+1 is `+`. Use `event.code` (`BracketLeft`, `Digit1`) for those
  chords; use `event.key` for letters and arrows.
- **Leave text fields alone.** Bare letters (`j`, `s`, …) and Alt chords
  (Alt+←, Alt+digit) do nothing while an `input`, `textarea` or
  `contenteditable` has focus; on macOS Option+arrow moves by word and
  Option+digit types a character there. Escape and `/` are the documented
  exceptions in `use-keyboard-navigation.ts`.
- **The split view's active half owns the rows.** With two halves on
  screen, the DOM walk and the row navigator only see the half marked
  `data-half-active="true"` (`SplitArea`); the other half registers no
  navigator.
- **Modals own their keys.** The navigation hook returns early while the
  palette, the create dialog or any `role="dialog"` is open. The detail
  _pane_ is not modal: inside it the keys belong to its controls, and
  Escape hands focus back to the cursor row.
- **A control that uses a global chord itself marks itself.** Board cards
  move with Alt+←/→, which is also history back/forward. The card handles
  the key and carries `data-owns-alt-arrows`; the history hook skips such
  targets (do not rely on `preventDefault` alone, a synthetic event may not
  be cancelable). Use the same pattern for the next conflict.
- **Advertise the shortcut.** Put `aria-keyshortcuts` on the control it
  triggers (the area tabs, the history buttons, the star, the saved
  filters) and the key in its `title`.
- **Call `preventDefault()`** when the shortcut acted, so WebKit does not
  also run its default (Cmd+[ is browser back, Cmd+, opens settings).

## Rows and the cursor

List-like views mark each row with `data-kbd-nav="row"` and
`data-row-id="<id>"`. The cursor is `useWorkspaceStore.selectedRowId`; the
open issue is `selectedIssueId`. A view registers a row navigator
(`src/lib/row-navigator.ts`) so j/k can step through rows the virtualizer has
not rendered. While the detail pane is open, moving the cursor also opens the
issue there ("the detail follows the cursor"). Focus moves between the
regions marked `data-region` with F6.

## Adding a shortcut

1. Pick the hook by concern (global chord, list navigation, history) and add
   a `case` there; keep the doc comment at the top of the hook in step.
2. Check the conflicts above: text fields, modals, the detail pane, the
   board, macOS Option characters.
3. Add `aria-keyshortcuts` to the control, a translated label in
   `locales/{en,de,fr}.json` if the control is new, and the key to the user
   guide tables.
4. Test the hook with dispatched `KeyboardEvent`s (see
   `use-keyboard-navigation.pane.test.ts`, `use-history-navigation.test.ts`)
   and the flow in an E2E spec with `browser.keys` (see
   `tests/e2e/w1-detail-pane.spec.ts`, `w2-areas`, `w3-find-again`).

## Troubleshooting

| Issue                                          | Check                                                           |
| ---------------------------------------------- | --------------------------------------------------------------- |
| Shortcut fires while typing                    | The handler's text-field check                                  |
| Shortcut does nothing on a Swiss/German layout | Match `event.code`, not `event.key`                             |
| Two features react to one chord                | `data-owns-alt-arrows`-style marker on the control that owns it |
| j/k do nothing                                 | Rows lack `data-kbd-nav="row"`, or a dialog has focus           |
| Browser default runs as well                   | `e.preventDefault()`                                            |
