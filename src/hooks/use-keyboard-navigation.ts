/**
 * useKeyboardNavigation — M5 vim-style navigation for the main window.
 *
 * Wires up the global keyboard shortcuts that drive the active list
 * view:
 *   - `j` / `↓`     select the next row (the detail follows it)
 *   - `k` / `↑`     select the previous row (the detail follows it)
 *   - `Enter`       open the selected row's issue; on the row the
 *                   detail already shows, move focus into the detail
 *   - `Escape`      inside the detail: back to the cursor row; in the
 *                   table: close the detail, else clear the cursor
 *   - `F6`          cycle sidebar, view and detail (Shift+F6 back)
 *   - `/`           switch to the search view and focus the search
 *                   input
 *   - `h`           collapse the current epic (epic view only)
 *   - `l`           expand the current epic (epic view only)
 *   - `s`           star or unstar the cursor row as a favourite
 *
 * Since Work-01 the detail sits beside the table (`IssueDetailPane`)
 * and is not modal: the table stays navigable. Below 1000 px it is
 * the modal `IssueDetailDrawer`, which owns its keys.
 *
 * Design rules:
 *   1. **Input guard.** When focus is inside an `<input>`, `<textarea>`
 *      or `contenteditable` element, the j/k/Enter/h/l keys are NOT
 *      intercepted — the user is editing text and we must not steal
 *      those keystrokes. Escape is still honoured so the user can
 *      blur the field (drawer close / cursor clear applies). The `/`
 *      shortcut is the single exception because it specifically means
 *      "leave the current input and go search" (matches GitHub /
 *      Linear / vim conventions).
 *   2. **Overlay guard.** When the command palette, a dialog or the
 *      modal detail drawer is open, the keys pass through to the
 *      overlay. Esc is owned by the overlay.
 *   3. **Cursor lifecycle.** The keyboard cursor lives in
 *      `useWorkspaceStore.selectedRowId`. Each view (list, epic,
 *      dep-graph, …) reads it and highlights its own row. The issue
 *      table registers a row navigator (`row-navigator.ts`), so j/k
 *      walk the whole list and the table scrolls the row into view;
 *      other views fall back to the mounted rows in document order.
 *   4. **No globals leakage.** The hook does not register a
 *      global event listener beyond the document keydown handler
 *      used by every other shortcut in the app. Listeners are
 *      removed on unmount.
 *
 * Integration:
 *   - `MainWindowContent` mounts the hook once per app session.
 *   - `IssueListView`, `EpicView`, `ReadyView`, `BlockedView`,
 *     `SearchView` render `data-row-selected="true"` on the row
 *     whose id matches `selectedRowId` (read via a small
 *     selector hook in each component).
 */
import { useEffect } from 'react'
import { useUIStore } from '@/store/ui-store'
import { useFavoritesStore } from '@/store/favorites-store'
import { useWorkspaceStore } from '@/store/workspace-store'
import { activeRowNavigator, stepRow } from '@/lib/row-navigator'
import { isWideWindow } from '@/hooks/use-wide-window'

/**
 * Selector shared by every list view: the elements that participate
 * in keyboard navigation. Each row carries:
 *   - `data-kbd-nav="row"` — opts the element into the keyboard nav
 *     contract (the hook walks only elements with this attribute).
 *   - `data-row-id="<issue-id>"` — the issue id the row represents;
 *     `h`/`l` use it to find the right epic chevron.
 *
 * We intentionally do NOT use `data-testid` for this — every view
 * has its own readable testid (`issue-row`, `ready-row`,
 * `blocked-row`, `search-result-row`, `epic-row`, `epic-child-row`)
 * and adding `data-testid="issue-row"` to a `ready-row` element
 * would clash with the existing test suite (`getByTestId` is an
 * exact match). `data-kbd-nav` is a parallel, opt-in contract so
 * the existing testids stay untouched.
 */
export interface KeyboardNavRow {
  id: string
  element: HTMLElement
  /** Optional: epic rows carry the epic id (== the row id), but the
   *  epic-view row also knows whether it is currently expanded. */
  isExpanded?: boolean
}

const ROW_SELECTOR = '[data-kbd-nav="row"][data-row-id]'

/** Where the keys walk rows: the active half of a split (Tempo-01 7b),
 *  else the whole page. */
function rowScope(): ParentNode {
  return document.querySelector('[data-half-active="true"]') ?? document
}

/**
 * Walk the DOM in document order and return the rows visible in the
 * active viewport. Falls back to `data-issue-id` when the row doesn't
 * carry `data-epic-id` (i.e. for list-style rows). The list is
 * filtered to elements currently in the DOM (the virtualizer
 * unmounts off-screen rows, so the DOM order is the only thing that
 * matters — we never read the full underlying data array here).
 */
function collectRows(): KeyboardNavRow[] {
  const nodes = rowScope().querySelectorAll<HTMLElement>(ROW_SELECTOR)
  const rows: KeyboardNavRow[] = []
  for (const node of Array.from(nodes)) {
    const id = node.getAttribute('data-row-id')
    if (id === null || id.length === 0) continue
    const expandedAttr = node.getAttribute('data-expanded')
    rows.push({
      id,
      element: node,
      isExpanded:
        expandedAttr === 'true'
          ? true
          : expandedAttr === 'false'
            ? false
            : undefined,
    })
  }
  return rows
}

/**
 * `true` when the active focus target is a text input the user is
 * actively typing into. We treat `<input>` (with the exception of
 * type=checkbox/radio/button which don't capture text), `<textarea>`,
 * `<select>` and `contenteditable` elements as "typing" surfaces.
 * `Escape` is still allowed even inside one — clearing focus is a
 * common, expected behaviour.
 */
function isTypingTarget(target: EventTarget | null): boolean {
  if (target === null) return false
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  if (tag === 'TEXTAREA') return true
  if (tag === 'SELECT') return true
  if (tag === 'INPUT') {
    const type = (target as HTMLInputElement).type
    // The bare `<input type="text">` is the typing surface we want
    // to protect. Buttons / checkboxes / radios are focusable but
    // they don't capture printable keys.
    if (
      type === 'text' ||
      type === 'search' ||
      type === 'email' ||
      type === 'password' ||
      type === 'tel' ||
      type === 'url' ||
      type === 'number'
    ) {
      return true
    }
  }
  if (target.isContentEditable) return true
  return false
}

/**
 * `true` when the keystroke originates inside a modal dialog. Dialogs
 * own their keyboard handling; the list navigation must not react to
 * keys pressed on a dialog's buttons.
 */
function isInsideDialog(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  // An open menu (e.g. the detail's «More» menu, portalled to <body>)
  // owns its keys too: its Escape closes the menu, not the pane.
  return (
    target.closest('[role="dialog"], [role="alertdialog"], [role="menu"]') !==
    null
  )
}

const FOCUS_SEARCH_EVENT = 'collier:focus-search-input'

/**
 * Imperatively focus the search input. Dispatched by the keyboard
 * hook on `/`; listened to by `SearchView`. Also useful from the
 * command palette ("Go to search…" command) — both paths share the
 * same event so the focus behaviour is identical.
 */
export function focusSearchInput(): void {
  window.dispatchEvent(new CustomEvent(FOCUS_SEARCH_EVENT))
}

/**
 * Toggle an epic's expand/collapse state. Reads the epic-view
 * component's row buttons via the DOM: the chevron carries
 * `data-testid="epic-chevron"` and a sibling `data-issue-id` on
 * the row. We click it programmatically — EpicView owns the state,
 * we just route the keystroke.
 */
function toggleEpicAt(id: string, expand: boolean): void {
  // Find the chevron inside the epic row matching `id`. The
  // epic-row uses `data-kbd-nav="row"` + `data-row-id` (same
  // contract as every other keyboard-navigable row), so we look
  // it up via the keyboard-nav selector and then drill into its
  // chevron button.
  const row = rowScope().querySelector<HTMLElement>(
    `[data-kbd-nav="row"][data-row-id="${cssEscape(id)}"]`
  )
  if (!row) return
  const chevron = row.querySelector<HTMLElement>('[data-testid="epic-chevron"]')
  if (!chevron) return
  const currentlyExpanded = chevron.getAttribute('data-expanded') === 'true'
  if (currentlyExpanded === expand) return
  chevron.click()
}

/**
 * Minimal CSS.escape polyfill — `CSS.escape` exists in every browser
 * we ship to (Tauri's webview is WebKit >= 16 / Chromium >= 110) but
 * the keyboard-nav hook is mounted during SSR-rendered test runs in
 * jsdom, which ships an incomplete polyfill. Guard with `typeof` so
 * unit tests in jsdom still resolve.
 */
function cssEscape(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value)
  }
  // Barebones fallback for jsdom: replace any non-identifier char.
  return value.replace(/[^a-zA-Z0-9_-]/g, '\\$&')
}

/**
 * Move the keyboard cursor to the row adjacent to `currentId` in the
 * `direction` (1 = forward = j, -1 = backward = k). Returns the new
 * row id, or `currentId` when the cursor cannot move (no rows, single
 * row, already at an end).
 *
 * If `currentId` is not in the rendered slice (e.g. it was unmounted
 * by the virtualizer or is in a different view), we anchor on the
 * first rendered row so a stray j/k does not feel "stuck".
 *
 * The cursor and the keyboard focus stay in sync: when the row the
 * cursor moves to is in the DOM, we focus it (without scrolling —
 * the row was just rendered above/below, never off-screen, because
 * the virtualizer keeps a 2*OVERSCAN window of neighbours). This is
 * the half of the ARIA grid pattern that bridges the global
 * keydown hook with the focus model — the grid's
 * `aria-activedescendant` already mirrors `selectedRowId`, so AT
 * users hear the new row's content the moment focus moves.
 */
function moveCursor(
  currentId: string | null,
  direction: 1 | -1
): string | null {
  const rows = collectRows()
  if (rows.length === 0) return null
  const index =
    currentId === null ? -1 : rows.findIndex(r => r.id === currentId)
  if (index === -1) {
    const first = rows[0]
    const last = rows[rows.length - 1]
    if (first === undefined || last === undefined) return null
    const target = direction === 1 ? first : last
    // Sync the DOM focus with the cursor on the first navigation
    // out of "no cursor" — without this the roving tabindex's
    // active row would have visual selection (data-row-selected=true
    // after the state update) but no keyboard focus, leaving the
    // user unable to press Enter immediately after landing on it.
    if (document.activeElement !== target.element) {
      target.element.focus({ preventScroll: true })
    }
    return target.id
  }
  const next = index + direction
  if (next < 0 || next >= rows.length) return currentId
  const row = rows[next]
  if (row === undefined) return currentId
  // Sync the DOM focus with the cursor. `focus({ preventScroll: true })`
  // because we know the row is on-screen — the virtualizer already
  // mounted the row immediately above or below the previous cursor.
  // Without `preventScroll`, Safari would jump-scroll to the row even
  // when the virtualizer's natural translateY already positions it
  // correctly, fighting the smooth-scroll behaviour.
  if (document.activeElement !== row.element) {
    row.element.focus({ preventScroll: true })
  }
  return row.id
}

/** The detail pane beside the table (Work-01 B), when it is shown. */
function detailPane(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-detail-pane="true"]')
}

function isInsideDetailPane(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest('[data-detail-pane="true"]') !== null
  )
}

/**
 * Move the cursor one row in `direction`. With a registered row
 * navigator (the issue table) through the whole list, scrolling the
 * row into view; otherwise through the mounted rows.
 */
function step(currentId: string | null, direction: 1 | -1): string | null {
  const navigator = activeRowNavigator()
  if (navigator !== null) {
    const next = stepRow(navigator.ids(), currentId, direction)
    if (next !== null) navigator.reveal(next)
    return next
  }
  return moveCursor(currentId, direction)
}

/** Give the cursor row (or the first row) keyboard focus. */
export function focusCursorRow(): void {
  const { selectedRowId } = useWorkspaceStore.getState()
  const navigator = activeRowNavigator()
  if (selectedRowId !== null && navigator !== null) {
    navigator.reveal(selectedRowId)
    return
  }
  const rows = collectRows()
  const row =
    rows.find(r => r.id === selectedRowId) ??
    (selectedRowId === null ? rows[0] : undefined)
  if (row !== undefined) {
    row.element.focus({ preventScroll: true })
    if (selectedRowId === null) {
      useWorkspaceStore.getState().setSelectedRowId(row.id)
    }
  }
}

/** The regions F6 cycles through: sidebar, the view, the detail. */
const REGION_SELECTORS = [
  '[data-region="sidebar"]',
  '[data-region="main"]',
  '[data-detail-pane="true"]',
] as const

function cycleRegion(direction: 1 | -1): void {
  const regions = REGION_SELECTORS.map(sel =>
    document.querySelector<HTMLElement>(sel)
  ).filter((el): el is HTMLElement => el !== null && el.offsetParent !== null)
  if (regions.length === 0) return
  const current = regions.findIndex(r => r.contains(document.activeElement))
  const next =
    regions[(current + direction + regions.length) % regions.length] ??
    regions[0]
  if (next === undefined) return
  if (next.getAttribute('data-region') === 'main' && collectRows().length > 0) {
    focusCursorRow()
    return
  }
  next.focus({ preventScroll: true })
}

/**
 * Mount the global keydown handler. Returns nothing — the hook is
 * fire-and-forget; `MainWindowContent` calls it exactly once.
 */
export function useKeyboardNavigation(): void {
  useEffect(() => {
    // Enter on the cursor row while the pane already shows it moves
    // focus into the pane. Capture phase: the row's own Enter handler
    // (which opens the issue) must not run first.
    const handleEnterCapture = (event: KeyboardEvent): void => {
      if (
        event.key !== 'Enter' ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      )
        return
      const { selectedIssueId, selectedRowId } = useWorkspaceStore.getState()
      if (selectedIssueId === null || selectedIssueId !== selectedRowId) return
      if (!(event.target instanceof Element)) return
      // The row itself (or the page), not a control inside the row:
      // Enter on an inline select must stay with the select.
      const onRow =
        event.target === document.body ||
        event.target.matches('[data-kbd-nav="row"]')
      if (!onRow) return
      const pane = detailPane()
      if (pane === null) return
      event.preventDefault()
      event.stopPropagation()
      pane.focus({ preventScroll: true })
    }

    const handleKeyDown = (event: KeyboardEvent): void => {
      // Modifier-laden keystrokes are owned by other shortcuts
      // (Cmd+K = palette, Cmd+, = preferences, Cmd+B = sidebar, Cmd+1…9 = issue tabs,
      // etc.). Don't intercept those — the modifier check covers
      // every shortcut registered by useKeyboardShortcuts.
      if (event.metaKey || event.ctrlKey || event.altKey) return

      const commandPaletteOpen = useUIStore.getState().commandPaletteOpen
      const createIssueOpen = useUIStore.getState().createIssueOpen
      const selectedIssueId = useWorkspaceStore.getState().selectedIssueId
      const selectedRowId = useWorkspaceStore.getState().selectedRowId
      const setSelectedRowId = useWorkspaceStore.getState().setSelectedRowId
      const openIssue = useWorkspaceStore.getState().openIssue

      // A narrow window shows the detail as a modal drawer, which
      // owns its keys (Escape closes it). Beside the table (Work-01)
      // the detail is a pane and the table stays navigable.
      const detailOpen = selectedIssueId !== null
      const paneMode = detailOpen && isWideWindow() && detailPane() !== null
      if (detailOpen && !paneMode) return
      if (commandPaletteOpen) return
      // The create-issue dialog (and any other modal) owns Enter/j/k
      // too: Enter must submit the dialog's focused button, not open
      // the row the list cursor still points at (Collier-m24).
      if (createIssueOpen) return
      if (isInsideDialog(event.target)) return

      if (event.key === 'F6') {
        event.preventDefault()
        cycleRegion(event.shiftKey ? -1 : 1)
        return
      }

      // Inside the pane the keys belong to the detail's controls;
      // Escape hands focus back to the table at the cursor row.
      if (isInsideDetailPane(event.target)) {
        // A text field keeps Escape (it cancels the edit); a closed
        // select or a button hands focus back.
        const textField =
          isTypingTarget(event.target) &&
          !(event.target instanceof HTMLSelectElement)
        if (event.key === 'Escape' && !textField) {
          event.preventDefault()
          focusCursorRow()
        }
        return
      }

      const typing = isTypingTarget(event.target)

      // `/` is special: even when typing in an input, we still
      // intercept it (matches GitHub / Linear / vim convention —
      // `/` always means "go search"). This is intentional and is
      // the only typing-surface shortcut.
      if (event.key === '/') {
        if (typing) {
          // Don't steal `/` when the user is literally typing it
          // (e.g. inside the search input itself or any other
          // text field). Only the bare keypress on the body
          // triggers the focus.
          return
        }
        event.preventDefault()
        useWorkspaceStore.getState().setActiveView('search')
        focusSearchInput()
        return
      }

      // Escape backs out one step: it closes the pane first (the
      // cursor stays), then clears the cursor. Even when typing
      // (outside the pane): the browser blurs the field as well.
      if (event.key === 'Escape') {
        if (paneMode) {
          useWorkspaceStore.getState().closeIssue()
          return
        }
        if (selectedRowId !== null) {
          setSelectedRowId(null)
        }
        return
      }

      // For every other shortcut, bail when the user is typing.
      if (typing) return

      // Arrow keys move the cursor only from a row (or the page);
      // elsewhere they belong to the focused control.
      const onRowOrBody =
        event.target === document.body ||
        (event.target instanceof Element &&
          event.target.closest('[data-kbd-nav="row"]') !== null)

      const move = (direction: 1 | -1) => {
        event.preventDefault()
        const next = step(selectedRowId, direction)
        if (next === null) return
        setSelectedRowId(next)
        // The pane follows the cursor (Work-01 decision 3).
        if (paneMode && next !== selectedIssueId) openIssue(next)
      }

      switch (event.key) {
        case 'j': {
          move(1)
          break
        }
        case 'k': {
          move(-1)
          break
        }
        case 'ArrowDown': {
          if (onRowOrBody) move(1)
          break
        }
        case 'ArrowUp': {
          if (onRowOrBody) move(-1)
          break
        }
        case 'Enter': {
          if (selectedRowId === null) return
          if (event.defaultPrevented) return
          event.preventDefault()
          openIssue(selectedRowId)
          break
        }
        case 'h': {
          // Collapse the current epic. Only meaningful on the
          // epic view; in any other view the chevron isn't
          // mounted and the call is a no-op.
          if (selectedRowId !== null) toggleEpicAt(selectedRowId, false)
          break
        }
        case 'l': {
          if (selectedRowId !== null) toggleEpicAt(selectedRowId, true)
          break
        }
        case 's': {
          // Star the cursor row (or the open issue) as a favourite
          // (Work-01 D). A local setting, never bd state.
          const id = selectedRowId ?? selectedIssueId
          const repo = useWorkspaceStore.getState().repoPath
          if (id === null || repo === null) return
          event.preventDefault()
          useFavoritesStore.getState().toggle(repo, id)
          break
        }
        default:
          break
      }
    }

    document.addEventListener('keydown', handleEnterCapture, true)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleEnterCapture, true)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [])
}
