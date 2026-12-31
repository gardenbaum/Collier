/**
 * Work-01 B: the keyboard hook with the detail beside the table.
 *
 * A wide window (matchMedia matches) plus a mounted
 * `[data-detail-pane]` puts the hook in pane mode: the table stays
 * navigable, the detail follows the cursor, Enter moves into the
 * pane, Escape steps back out, F6 cycles the regions.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useUIStore } from '@/store/ui-store'
import { useWorkspaceStore } from '@/store/workspace-store'
import { registerRowNavigator } from '@/lib/row-navigator'
import {
  focusCursorRow,
  useKeyboardNavigation,
} from './use-keyboard-navigation'

function setWide(matches: boolean): void {
  vi.spyOn(window, 'matchMedia').mockImplementation(
    query =>
      ({
        matches,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }) as unknown as MediaQueryList
  )
}

function press(
  key: string,
  target: EventTarget = document.body,
  init: KeyboardEventInit = {}
): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    ...init,
  })
  target.dispatchEvent(event)
  return event
}

/** jsdom has no layout: mark an element as rendered for F6. */
function shown<T extends HTMLElement>(el: T): T {
  Object.defineProperty(el, 'offsetParent', { value: document.body })
  return el
}

function makeRow(id: string, parent: HTMLElement = document.body): HTMLElement {
  const el = document.createElement('div')
  el.setAttribute('data-kbd-nav', 'row')
  el.setAttribute('data-row-id', id)
  el.setAttribute('data-issue-id', id)
  el.setAttribute('data-testid', 'issue-row')
  el.tabIndex = -1
  parent.appendChild(el)
  return el
}

function makePane(): HTMLElement {
  const pane = shown(document.createElement('section'))
  pane.setAttribute('data-detail-pane', 'true')
  pane.tabIndex = -1
  const button = document.createElement('button')
  button.textContent = 'edit'
  pane.appendChild(button)
  document.body.appendChild(pane)
  return pane
}

function paneButton(pane: HTMLElement): HTMLButtonElement {
  const button = pane.querySelector('button')
  if (button === null) throw new Error('pane has no button')
  return button
}

let unregister: (() => void) | null = null
const reveal = vi.fn()

function navigator(ids: string[]): void {
  unregister = registerRowNavigator({ ids: () => ids, reveal })
}

describe('useKeyboardNavigation — detail pane', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    reveal.mockReset()
    setWide(true)
    useUIStore.setState({ commandPaletteOpen: false, createIssueOpen: false })
    useWorkspaceStore.setState({
      repoPath: '/test',
      activeView: 'list',
      selectedIssueId: 'A',
      selectedRowId: 'A',
    })
  })

  afterEach(() => {
    unregister?.()
    unregister = null
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('j moves the cursor through the whole list and the detail follows', () => {
    makePane()
    navigator(['A', 'B', 'C'])
    renderHook(() => useKeyboardNavigation())

    press('j')

    expect(useWorkspaceStore.getState().selectedRowId).toBe('B')
    expect(useWorkspaceStore.getState().selectedIssueId).toBe('B')
    expect(reveal).toHaveBeenCalledWith('B')
  })

  it('k and the arrow keys move back; arrows only from a row or the page', () => {
    makePane()
    const row = makeRow('B')
    const outside = document.createElement('button')
    document.body.appendChild(outside)
    navigator(['A', 'B', 'C'])
    useWorkspaceStore.setState({ selectedIssueId: 'B', selectedRowId: 'B' })
    renderHook(() => useKeyboardNavigation())

    press('ArrowDown', outside)
    expect(useWorkspaceStore.getState().selectedRowId).toBe('B')

    press('ArrowUp', row)
    expect(useWorkspaceStore.getState().selectedIssueId).toBe('A')

    press('ArrowDown')
    press('k')
    expect(useWorkspaceStore.getState().selectedRowId).toBe('A')
  })

  it('Escape in the table closes the pane and keeps the cursor', () => {
    makePane()
    navigator(['A', 'B'])
    renderHook(() => useKeyboardNavigation())

    press('Escape')

    expect(useWorkspaceStore.getState().selectedIssueId).toBeNull()
    expect(useWorkspaceStore.getState().selectedRowId).toBe('A')
  })

  it('Escape in an open menu leaves the pane open', () => {
    makePane()
    navigator(['A', 'B'])
    renderHook(() => useKeyboardNavigation())
    const menu = document.createElement('div')
    menu.setAttribute('role', 'menu')
    const item = document.createElement('div')
    menu.appendChild(item)
    document.body.appendChild(menu)

    press('Escape', item)

    expect(useWorkspaceStore.getState().selectedIssueId).not.toBeNull()
    menu.remove()
  })

  it('Escape inside the pane hands focus back to the cursor row', () => {
    const pane = makePane()
    navigator(['A', 'B'])
    renderHook(() => useKeyboardNavigation())

    const event = press('Escape', paneButton(pane))

    expect(event.defaultPrevented).toBe(true)
    expect(reveal).toHaveBeenCalledWith('A')
    expect(useWorkspaceStore.getState().selectedIssueId).toBe('A')
  })

  it('Escape on a select in the pane returns too, a text field keeps it', () => {
    const pane = makePane()
    const select = document.createElement('select')
    const input = document.createElement('input')
    pane.append(select, input)
    navigator(['A', 'B'])
    renderHook(() => useKeyboardNavigation())

    press('Escape', input)
    expect(reveal).not.toHaveBeenCalled()
    press('Escape', select)
    expect(reveal).toHaveBeenCalledWith('A')
  })

  it('other keys inside the pane belong to its controls', () => {
    const pane = makePane()
    navigator(['A', 'B'])
    renderHook(() => useKeyboardNavigation())

    press('j', paneButton(pane))

    expect(useWorkspaceStore.getState().selectedRowId).toBe('A')
  })

  it('Enter on the row the pane shows moves focus into the pane', () => {
    const pane = makePane()
    const row = makeRow('A')
    navigator(['A', 'B'])
    renderHook(() => useKeyboardNavigation())
    const rowEnter = vi.fn()
    row.addEventListener('keydown', rowEnter)

    const event = press('Enter', row)

    expect(event.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(pane)
    expect(rowEnter).not.toHaveBeenCalled()
  })

  it('Enter on a control inside the shown row stays with the control', () => {
    const pane = makePane()
    const row = makeRow('A')
    const select = document.createElement('select')
    row.appendChild(select)
    renderHook(() => useKeyboardNavigation())

    const event = press('Enter', select)

    expect(event.defaultPrevented).toBe(false)
    expect(document.activeElement).not.toBe(pane)
  })

  it('Enter on another row is left to the row (it opens that issue)', () => {
    const pane = makePane()
    const row = makeRow('B')
    useWorkspaceStore.setState({ selectedRowId: 'B' })
    renderHook(() => useKeyboardNavigation())

    press('Enter', row)
    press('Enter', row, { ctrlKey: true })
    press('Enter', paneButton(pane))

    expect(document.activeElement).not.toBe(pane)
  })

  it('Enter does nothing special without a pane on screen', () => {
    const row = makeRow('A')
    setWide(false)
    renderHook(() => useKeyboardNavigation())

    const event = press('Enter', row)

    expect(event.defaultPrevented).toBe(false)
  })

  it('a narrow window keeps the modal drawer: keys are ignored', () => {
    setWide(false)
    makePane()
    navigator(['A', 'B'])
    renderHook(() => useKeyboardNavigation())

    press('j')

    expect(useWorkspaceStore.getState().selectedRowId).toBe('A')
  })

  it('F6 and Shift+F6 cycle sidebar, view and detail', () => {
    const sidebar = shown(document.createElement('aside'))
    sidebar.setAttribute('data-region', 'sidebar')
    sidebar.tabIndex = -1
    const main = shown(document.createElement('div'))
    main.setAttribute('data-region', 'main')
    main.tabIndex = -1
    document.body.append(sidebar, main)
    const pane = makePane()
    renderHook(() => useKeyboardNavigation())

    press('F6')
    expect(document.activeElement).toBe(sidebar)
    press('F6', sidebar)
    expect(document.activeElement).toBe(main)
    press('F6', main)
    expect(document.activeElement).toBe(pane)
    press('F6', pane, { shiftKey: true })
    expect(document.activeElement).toBe(main)
  })

  it('F6 into the view lands on the cursor row when there are rows', () => {
    const main = shown(document.createElement('div'))
    main.setAttribute('data-region', 'main')
    main.tabIndex = -1
    document.body.append(main)
    const row = makeRow('A', main)
    const pane = makePane()
    pane.focus()
    renderHook(() => useKeyboardNavigation())

    press('F6', pane)

    expect(document.activeElement).toBe(row)
  })

  it('F6 without any region does nothing', () => {
    useWorkspaceStore.setState({ selectedIssueId: null })
    renderHook(() => useKeyboardNavigation())

    const event = press('F6')

    expect(event.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(document.body)
  })
})

describe('focusCursorRow', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    useWorkspaceStore.setState({ selectedRowId: null, selectedIssueId: null })
  })

  it('without a cursor focuses the first row and makes it the cursor', () => {
    const first = makeRow('A')
    makeRow('B')

    focusCursorRow()

    expect(document.activeElement).toBe(first)
    expect(useWorkspaceStore.getState().selectedRowId).toBe('A')
  })

  it('focuses the mounted cursor row without a navigator', () => {
    makeRow('A')
    const second = makeRow('B')
    useWorkspaceStore.setState({ selectedRowId: 'B' })

    focusCursorRow()

    expect(document.activeElement).toBe(second)
  })

  it('does nothing when the cursor row is not mounted', () => {
    makeRow('A')
    useWorkspaceStore.setState({ selectedRowId: 'Z' })

    focusCursorRow()

    expect(document.activeElement).toBe(document.body)
  })
})
