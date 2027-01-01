/**
 * Tests for the actually-used `use-keyboard-shortcuts` hook (the
 * kbd-shortcut registration used by the main window to handle
 * Cmd+, and Cmd+B). The kebab-case filename is the live module
 * path imported from `useMainWindowEventListeners.ts`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useUIStore } from '@/store/ui-store'
import { useWorkspaceStore } from '@/store/workspace-store'
import type { CommandContext } from '@/lib/commands/types'
import { useKeyboardShortcuts } from './use-keyboard-shortcuts'
import { useSavedViewsStore } from '@/store/saved-views-store'
import { useIssueFilterStore } from '@/store/issue-filter-store'
import { splitOf, useSplitViewStore } from '@/store/split-view-store'

const { mockExecuteCommand } = vi.hoisted(() => ({
  mockExecuteCommand: vi.fn(),
}))

vi.mock('@/lib/commands/registry', () => ({
  executeCommand: mockExecuteCommand,
}))

const makeContext = (): CommandContext => ({
  openPreferences: vi.fn(),
  showToast: vi.fn(),
})

function pressKey(
  key: string,
  mods: { meta?: boolean; ctrl?: boolean; shift?: boolean } = {}
) {
  window.document.dispatchEvent(
    new KeyboardEvent('keydown', {
      key,
      metaKey: !!mods.meta,
      ctrlKey: !!mods.ctrl,
      shiftKey: !!mods.shift,
      bubbles: true,
    })
  )
}

describe('useKeyboardShortcuts (kebab-case module)', () => {
  beforeEach(() => {
    useUIStore.setState({
      sidebarVisible: true,
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('opens the shortcuts overview on ? outside text fields', () => {
    useUIStore.setState({ shortcutsOpen: false })
    renderHook(() => useKeyboardShortcuts(makeContext()))
    const input = document.createElement('input')
    document.body.append(input)
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: '?', shiftKey: true, bubbles: true })
    )
    expect(useUIStore.getState().shortcutsOpen).toBe(false)
    input.remove()
    const modal = document.createElement('div')
    modal.setAttribute('aria-modal', 'true')
    document.body.append(modal)
    pressKey('?', { shift: true })
    expect(useUIStore.getState().shortcutsOpen).toBe(false)
    modal.remove()
    pressKey('?', { shift: true })
    expect(useUIStore.getState().shortcutsOpen).toBe(true)
  })

  it('starts a new issue on Cmd/Ctrl+N, not on Shift+Cmd+N', () => {
    mockExecuteCommand.mockClear()
    const ctx = makeContext()
    renderHook(() => useKeyboardShortcuts(ctx))
    pressKey('n', { meta: true, shift: true })
    expect(mockExecuteCommand).not.toHaveBeenCalled()
    pressKey('n', { ctrl: true })
    expect(mockExecuteCommand).toHaveBeenCalledWith('create-issue', ctx)
  })

  it('opens preferences when Cmd+, is pressed', () => {
    const ctx = makeContext()
    renderHook(() => useKeyboardShortcuts(ctx))

    pressKey(',', { meta: true })

    expect(ctx.openPreferences).toHaveBeenCalledTimes(1)
  })

  it('opens preferences when Ctrl+, is pressed', () => {
    const ctx = makeContext()
    renderHook(() => useKeyboardShortcuts(ctx))

    pressKey(',', { ctrl: true })

    expect(ctx.openPreferences).toHaveBeenCalledTimes(1)
  })

  it('toggles the sidebar when Cmd+B is pressed (visible -> hidden)', () => {
    const ctx = makeContext()
    renderHook(() => useKeyboardShortcuts(ctx))

    pressKey('b', { meta: true })

    expect(useUIStore.getState().sidebarVisible).toBe(false)
  })

  it('toggles the sidebar when Ctrl+B is pressed (hidden -> visible)', () => {
    useUIStore.setState({ sidebarVisible: false })
    const ctx = makeContext()
    renderHook(() => useKeyboardShortcuts(ctx))

    pressKey('B', { ctrl: true })

    expect(useUIStore.getState().sidebarVisible).toBe(true)
  })

  it('ignores the bare key when no modifier is held', () => {
    const ctx = makeContext()
    renderHook(() => useKeyboardShortcuts(ctx))

    pressKey(',')
    pressKey('b')

    expect(ctx.openPreferences).not.toHaveBeenCalled()
    expect(useUIStore.getState().sidebarVisible).toBe(true)
  })

  it('ignores other modified keys (Cmd+2, Cmd+a, etc.)', () => {
    const ctx = makeContext()
    renderHook(() => useKeyboardShortcuts(ctx))

    pressKey('1', { meta: true })
    pressKey('2', { meta: true })
    pressKey('a', { meta: true })
    pressKey('Escape', { meta: true })

    expect(ctx.openPreferences).not.toHaveBeenCalled()
    expect(useUIStore.getState().sidebarVisible).toBe(true)
  })

  it('detaches the document keydown listener on unmount', () => {
    const ctx = makeContext()
    const { unmount } = renderHook(() => useKeyboardShortcuts(ctx))

    pressKey(',', { meta: true })
    expect(ctx.openPreferences).toHaveBeenCalledTimes(1)

    unmount()

    pressKey(',', { meta: true })
    expect(ctx.openPreferences).toHaveBeenCalledTimes(1)
  })

  it('opens the workspace folder picker on Cmd/Ctrl+O', () => {
    mockExecuteCommand.mockReset()
    const ctx = makeContext()
    renderHook(() => useKeyboardShortcuts(ctx))

    pressKey('o', { meta: true })
    pressKey('o', { ctrl: true })

    expect(mockExecuteCommand).toHaveBeenCalledTimes(2)
    expect(mockExecuteCommand).toHaveBeenCalledWith(
      'workspace-open-folder',
      ctx
    )
  })

  it('opens the workspace switcher on Cmd/Ctrl+Shift+O', () => {
    mockExecuteCommand.mockReset()
    const ctx = makeContext()
    renderHook(() => useKeyboardShortcuts(ctx))

    pressKey('O', { meta: true, shift: true })

    expect(mockExecuteCommand).toHaveBeenCalledWith('workspace-switch', ctx)
  })

  it('ignores a bare o without a modifier', () => {
    mockExecuteCommand.mockReset()
    const ctx = makeContext()
    renderHook(() => useKeyboardShortcuts(ctx))

    pressKey('o')

    expect(mockExecuteCommand).not.toHaveBeenCalled()
  })

  it('toggles the detail on Cmd/Ctrl+. (Work-01)', () => {
    useWorkspaceStore.setState({ selectedIssueId: null, selectedRowId: 'r-1' })
    renderHook(() => useKeyboardShortcuts(makeContext()))

    pressKey('.', { ctrl: true })
    expect(useWorkspaceStore.getState().selectedIssueId).toBe('r-1')

    pressKey('.', { meta: true })
    expect(useWorkspaceStore.getState().selectedIssueId).toBeNull()
  })

  it('opens the areas on Cmd/Ctrl+Shift+1…5 by the physical digit key', () => {
    useWorkspaceStore.setState({ activeView: 'list' })
    renderHook(() => useKeyboardShortcuts(makeContext()))
    const press = (code: string, init: KeyboardEventInit) =>
      window.document.dispatchEvent(
        new KeyboardEvent('keydown', { code, bubbles: true, ...init })
      )

    press('Digit2', { key: '"', ctrlKey: true, shiftKey: true })
    expect(useWorkspaceStore.getState().activeView).toBe('status')
    press('Digit5', { key: '%', metaKey: true, shiftKey: true })
    expect(useWorkspaceStore.getState().activeView).toBe('raw')
    // Without Shift, Cmd+1 belongs to the issue tabs.
    press('Digit1', { key: '1', ctrlKey: true })
    expect(useWorkspaceStore.getState().activeView).toBe('raw')
    press('Digit6', { key: '&', ctrlKey: true, shiftKey: true })
    expect(useWorkspaceStore.getState().activeView).toBe('raw')
  })
})

describe('useKeyboardShortcuts — Alt+digit applies saved filters (Work-01)', () => {
  const REPO = '/tmp/saved'
  const filter = {
    status: ['open'],
    priority: [],
    type: [],
    labels: [],
    assignees: [],
  }

  beforeEach(() => {
    useSavedViewsStore.setState({ byRepo: {} })
    useWorkspaceStore.setState({ repoPath: REPO, activeView: 'ready' })
    useSavedViewsStore.getState().saveView(REPO, 'Open', filter, null)
  })

  const altDigit = (code: string, target: EventTarget = document.body) => {
    const event = new KeyboardEvent('keydown', {
      key: '¡',
      code,
      altKey: true,
      bubbles: true,
      cancelable: true,
    })
    target.dispatchEvent(event)
    return event
  }

  it('applies the first saved filter on Alt+1, ignores Alt+2 without one', () => {
    const { unmount } = renderHook(() => useKeyboardShortcuts(makeContext()))
    expect(altDigit('Digit2').defaultPrevented).toBe(false)
    expect(useWorkspaceStore.getState().activeView).toBe('ready')
    expect(altDigit('Digit1').defaultPrevented).toBe(true)
    expect(useWorkspaceStore.getState().activeView).toBe('list')
    expect(useIssueFilterStore.getState().status).toEqual(['open'])
    unmount()
  })

  it('leaves Alt+digit to a text field', () => {
    const { unmount } = renderHook(() => useKeyboardShortcuts(makeContext()))
    const input = document.createElement('input')
    document.body.appendChild(input)
    expect(altDigit('Digit1', input).defaultPrevented).toBe(false)
    expect(useWorkspaceStore.getState().activeView).toBe('ready')
    input.remove()
    unmount()
  })

  it('leaves Alt+digit to an editable element and ignores other Alt keys', () => {
    const { unmount } = renderHook(() => useKeyboardShortcuts(makeContext()))
    const editable = document.createElement('div')
    editable.contentEditable = 'true'
    Object.defineProperty(editable, 'isContentEditable', { value: true })
    document.body.appendChild(editable)
    expect(altDigit('Digit1', editable).defaultPrevented).toBe(false)
    expect(altDigit('KeyA').defaultPrevented).toBe(false)
    expect(useWorkspaceStore.getState().activeView).toBe('ready')
    editable.remove()
    unmount()
  })
})

describe('useKeyboardShortcuts — split view (Tempo-01 7b)', () => {
  const REPO = '/tmp/split-keys'
  const press = (init: KeyboardEventInit) => {
    const event = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      ...init,
    })
    window.document.dispatchEvent(event)
    return event
  }
  const split = () => splitOf(useSplitViewStore.getState(), REPO)

  beforeEach(() => {
    useSplitViewStore.setState({ byWorkspace: {} })
    useWorkspaceStore.setState({ repoPath: REPO, activeView: 'list' })
  })

  it('splits and joins with Cmd/Ctrl+\\ by character or key position', () => {
    const { unmount } = renderHook(() => useKeyboardShortcuts(makeContext()))
    press({ key: '\\', metaKey: true })
    expect(split()).not.toBeNull()
    press({ key: '$', code: 'Backslash', ctrlKey: true })
    expect(split()).toBeNull()
    // Swiss layout: Alt (and Shift) make the character.
    press({ key: '\\', code: 'Digit7', ctrlKey: true, altKey: true })
    expect(split()).not.toBeNull()
    expect(
      press({ key: '§', code: 'Backslash', ctrlKey: true, altKey: true })
        .defaultPrevented
    ).toBe(false)
    useWorkspaceStore.setState({ repoPath: null })
    expect(press({ key: '\\', metaKey: true }).defaultPrevented).toBe(false)
    unmount()
  })

  it('makes a half active with Cmd/Ctrl+Alt+arrows, only while split', () => {
    const { unmount } = renderHook(() => useKeyboardShortcuts(makeContext()))
    expect(
      press({ key: 'ArrowRight', metaKey: true, altKey: true }).defaultPrevented
    ).toBe(false)
    useSplitViewStore.getState().toggle(REPO)
    press({ key: 'ArrowRight', metaKey: true, altKey: true })
    expect(split()?.active).toBe('right')
    press({ key: 'ArrowLeft', ctrlKey: true, altKey: true })
    expect(split()?.active).toBe('left')
    useWorkspaceStore.setState({ repoPath: null })
    expect(
      press({ key: 'ArrowLeft', ctrlKey: true, altKey: true }).defaultPrevented
    ).toBe(false)
    unmount()
  })
})
