import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@/test/test-utils'
import { applyBatchToRows } from '@/lib/workspace-rows'
import { issueRow } from '@/test/issue-rows'
import { seedWorkspaceRows, watcherBatch } from '@/test/workspace-rows'
import { tabsOf, useIssueTabsStore } from '@/store/issue-tabs-store'
import { useWorkspaceStore } from '@/store/workspace-store'
import {
  closeIssueTab,
  requestCloseIssueTab,
  useIssueTabs,
  useIssueTabsRows,
} from './useIssueTabs'

const toastInfo = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { info: toastInfo } }))

const REPO = '/tmp/tab-hook'
const tabs = () => tabsOf(useIssueTabsStore.getState(), REPO)
const ids = () => tabs().tabs.map(tab => `${tab.id}${tab.preview ? '*' : ''}`)
const open = (id: string) =>
  act(() => useWorkspaceStore.getState().openIssue(id))
const selected = () => useWorkspaceStore.getState().selectedIssueId

function key(init: KeyboardEventInit, target: EventTarget = document.body) {
  const event = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    ...init,
  })
  act(() => {
    target.dispatchEvent(event)
  })
  return event
}

function mouse(type: string, target: Element, init: MouseEventInit = {}) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    ...init,
  })
  act(() => {
    target.dispatchEvent(event)
  })
  return event
}

beforeEach(() => {
  localStorage.clear()
  useIssueTabsStore.setState({ byWorkspace: {}, confirmClose: null })
  useWorkspaceStore.setState({
    repoPath: REPO,
    selectedIssueId: null,
    selectedRowId: null,
    lastIssueId: null,
  })
  toastInfo.mockClear()
})

afterEach(() => {
  document.body.innerHTML = ''
})

describe('useIssueTabs', () => {
  it('shows each opened issue in the preview tab', () => {
    renderHook(() => useIssueTabs())
    open('a')
    open('b')
    expect(ids()).toEqual(['b*'])
  })

  it('shows an issue already open at mount and restores the last tab', () => {
    useIssueTabsStore.getState().pin('/other', 'o-1')
    useIssueTabsStore.getState().show('/other', 'o-1')
    useWorkspaceStore.setState({ selectedIssueId: 'x' })
    const { unmount } = renderHook(() => useIssueTabs())
    expect(ids()).toEqual(['x*'])
    act(() => useWorkspaceStore.getState().switchWorkspace('/other'))
    expect(useWorkspaceStore.getState().lastIssueId).toBe('o-1')
    unmount()
  })

  it('opens rows in the background with Cmd/Ctrl+click and a middle click', () => {
    renderHook(() => useIssueTabs())
    document.body.innerHTML = `
      <div data-issue-id="row-1"><span id="inner">t</span><input id="box"></div>
      <div data-kbd-nav="row" data-row-id="row-2"></div>
      <div id="plain"></div>`
    const inner = document.getElementById('inner') as Element
    const click = mouse('click', inner, { metaKey: true })
    expect(click.defaultPrevented).toBe(true)
    expect(
      mouse('mousedown', document.querySelector('[data-row-id]') as Element, {
        button: 1,
      }).defaultPrevented
    ).toBe(true)
    mouse('auxclick', document.querySelector('[data-row-id]') as Element, {
      button: 1,
    })
    expect(ids()).toEqual(['row-1', 'row-2'])
    // Plain clicks, clicks in a field and other buttons stay with the page.
    expect(mouse('click', inner).defaultPrevented).toBe(false)
    expect(
      mouse('click', document.getElementById('box') as Element, {
        ctrlKey: true,
      }).defaultPrevented
    ).toBe(false)
    expect(
      mouse('click', document.getElementById('plain') as Element, {
        ctrlKey: true,
      }).defaultPrevented
    ).toBe(false)
    mouse('auxclick', inner, { button: 2 })
    expect(
      mouse('mousedown', document.getElementById('plain') as Element, {
        button: 1,
      }).defaultPrevented
    ).toBe(false)
    useWorkspaceStore.setState({ repoPath: null })
    mouse('click', inner, { ctrlKey: true })
    mouse('dblclick', inner)
    expect(ids()).toEqual(['row-1', 'row-2'])
  })

  it('fixes a tab on a double click and on typing in the detail', () => {
    renderHook(() => useIssueTabs())
    document.body.innerHTML = `
      <div data-issue-id="a"></div>
      <section data-testid="issue-detail-drawer"><textarea></textarea></section>
      <textarea id="outside"></textarea>`
    open('a')
    mouse('dblclick', document.querySelector('[data-issue-id]') as Element)
    expect(ids()).toEqual(['a'])
    open('b')
    act(() => {
      document
        .getElementById('outside')
        ?.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(ids()).toEqual(['a', 'b*'])
    const area = document.querySelector(
      'section textarea'
    ) as HTMLTextAreaElement
    act(() => {
      area.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
      area.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(ids()).toEqual(['a', 'b'])
    act(() => useWorkspaceStore.setState({ selectedIssueId: null }))
    act(() => {
      area.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(ids()).toEqual(['a', 'b'])
  })

  it('moves between tabs with Ctrl+Tab and Cmd/Ctrl+digits', () => {
    renderHook(() => useIssueTabs())
    for (const id of ['a', 'b', 'c']) useIssueTabsStore.getState().pin(REPO, id)
    open('a')
    key({ key: 'Tab', ctrlKey: true })
    expect(selected()).toBe('b')
    key({ key: 'Tab', ctrlKey: true, shiftKey: true })
    key({ key: 'Tab', ctrlKey: true, shiftKey: true })
    expect(selected()).toBe('c')
    key({ key: '2', code: 'Digit2', metaKey: true })
    expect(selected()).toBe('b')
    key({ key: '9', code: 'Digit9', ctrlKey: true })
    expect(selected()).toBe('c')
    expect(
      key({ key: '7', code: 'Digit7', ctrlKey: true }).defaultPrevented
    ).toBe(true)
    expect(selected()).toBe('c')
    // Shift+digit is an area, Alt+digit a saved filter.
    expect(
      key({ key: '"', code: 'Digit2', ctrlKey: true, shiftKey: true })
        .defaultPrevented
    ).toBe(false)
    expect(
      key({ key: '1', code: 'Digit1', ctrlKey: true, altKey: true })
        .defaultPrevented
    ).toBe(false)
  })

  it('leaves tab keys alone without tabs or a workspace', () => {
    renderHook(() => useIssueTabs())
    expect(key({ key: 'Tab', ctrlKey: true }).defaultPrevented).toBe(false)
    expect(
      key({ key: '1', code: 'Digit1', metaKey: true }).defaultPrevented
    ).toBe(false)
    expect(key({ key: 'w', metaKey: true }).defaultPrevented).toBe(false)
    expect(key({ key: 'x', metaKey: true }).defaultPrevented).toBe(false)
    expect(key({ key: 'Tab' }).defaultPrevented).toBe(false)
    useWorkspaceStore.setState({ repoPath: null })
    expect(key({ key: 'w', metaKey: true }).defaultPrevented).toBe(false)
  })

  it('closes with Cmd/Ctrl+W and reopens with Cmd/Ctrl+Shift+T', () => {
    renderHook(() => useIssueTabs())
    useIssueTabsStore.getState().pin(REPO, 'a')
    useIssueTabsStore.getState().pin(REPO, 'b')
    open('a')
    key({ key: 'w', metaKey: true })
    expect(ids()).toEqual(['b'])
    expect(selected()).toBe('b')
    key({ key: 'W', ctrlKey: true })
    expect(selected()).toBeNull()
    expect(useWorkspaceStore.getState().lastIssueId).toBeNull()
    key({ key: 'T', ctrlKey: true, shiftKey: true })
    expect(selected()).toBe('b')
    expect(ids()).toEqual(['b'])
    key({ key: 't', metaKey: true, shiftKey: true })
    expect(ids()).toEqual(['b', 'a'])
    expect(selected()).toBe('a')
    expect(
      key({ key: 't', metaKey: true, shiftKey: true }).defaultPrevented
    ).toBe(true)
    expect(selected()).toBe('a')
  })

  it('asks before closing a tab with unsaved input', () => {
    renderHook(() => useIssueTabs())
    document.body.innerHTML =
      '<section data-testid="issue-detail-drawer"><input type="text"></section>'
    open('a')
    const input = document.querySelector('input') as HTMLInputElement
    act(() => {
      input.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    })
    input.value = 'draft'
    key({ key: 'w', metaKey: true })
    expect(useIssueTabsStore.getState().confirmClose).toEqual({
      repo: REPO,
      id: 'a',
    })
    expect(ids()).toEqual(['a*'])
  })

  it('fixes a tab with Cmd/Ctrl+Enter, from the detail or the cursor row', () => {
    renderHook(() => useIssueTabs())
    expect(key({ key: 'Enter', metaKey: true }).defaultPrevented).toBe(false)
    useWorkspaceStore.setState({ selectedRowId: 'row' })
    key({ key: 'Enter', metaKey: true })
    expect(selected()).toBe('row')
    expect(ids()).toEqual(['row'])
    open('next')
    document.body.innerHTML = '<textarea></textarea>'
    key(
      { key: 'Enter', ctrlKey: true },
      document.querySelector('textarea') as Element
    )
    expect(ids()).toEqual(['row', 'next*'])
    key({ key: 'Enter', ctrlKey: true })
    expect(ids()).toEqual(['row', 'next'])
    expect(
      key({ key: 'Enter', ctrlKey: true, shiftKey: true }).defaultPrevented
    ).toBe(false)
  })
})

describe('closeIssueTab', () => {
  it('only moves the detail when the closed tab is the open one', () => {
    useIssueTabsStore.getState().pin(REPO, 'a')
    useIssueTabsStore.getState().pin(REPO, 'b')
    useWorkspaceStore.setState({ selectedIssueId: 'b' })
    closeIssueTab(REPO, 'a')
    expect(selected()).toBe('b')
    requestCloseIssueTab(REPO, 'b')
    expect(selected()).toBeNull()
  })
})

describe('useIssueTabsRows', () => {
  const row = (id: string) => issueRow({ id, title: id })

  it('closes the tab of an issue that was seen and is gone', () => {
    renderHook(() => useIssueTabs())
    seedWorkspaceRows(REPO, [row('a'), row('b'), row('c')])
    for (const id of ['a', 'b', 'c', 'gate-1'])
      useIssueTabsStore.getState().pin(REPO, id)
    open('b')
    renderHook(() => useIssueTabsRows(REPO))
    act(() => {
      applyBatchToRows(
        watcherBatch(REPO, { kind: 'baseline', upserts: [row('a'), row('c')] })
      )
    })
    // A gate never was in the rows: its tab stays.
    expect(ids()).toEqual(['a', 'c', 'gate-1'])
    expect(selected()).toBe('a')
    expect(toastInfo).toHaveBeenCalledTimes(1)
    act(() => {
      applyBatchToRows(watcherBatch(REPO, { kind: 'baseline', upserts: [] }))
    })
    expect(ids()).toEqual(['gate-1'])
    act(() => useIssueTabsStore.getState().close(REPO, 'gate-1'))
    useWorkspaceStore.setState({ selectedIssueId: 'c' })
  })

  it('closes the detail when the last tab goes', () => {
    renderHook(() => useIssueTabs())
    seedWorkspaceRows(REPO, [row('a')])
    open('a')
    renderHook(() => useIssueTabsRows(REPO))
    act(() => {
      applyBatchToRows(watcherBatch(REPO, { kind: 'baseline', upserts: [] }))
    })
    expect(selected()).toBeNull()
  })

  it('waits for a real read while the rows come from the start cache', () => {
    useIssueTabsStore.getState().pin(REPO, 'a')
    renderHook(() => useIssueTabsRows(REPO))
    expect(ids()).toEqual(['a'])
  })

  it('fixes the open tab while its write is in flight, then settles input', () => {
    renderHook(() => useIssueTabs())
    seedWorkspaceRows(REPO, [row('a')])
    document.body.innerHTML =
      '<section data-testid="issue-detail-drawer"><input type="text"></section>'
    open('a')
    renderHook(() => useIssueTabsRows(REPO))
    const input = document.querySelector('input') as HTMLInputElement
    act(() => {
      input.focus()
    })
    input.value = 'saved'
    act(() => {
      applyBatchToRows(
        watcherBatch(REPO, {
          kind: 'baseline',
          upserts: [row('a')],
          pending: ['a'],
        })
      )
    })
    expect(ids()).toEqual(['a'])
    act(() => {
      applyBatchToRows(
        watcherBatch(REPO, {
          kind: 'baseline',
          upserts: [row('a')],
          pending: [],
        })
      )
    })
    key({ key: 'w', metaKey: true })
    expect(useIssueTabsStore.getState().confirmClose).toBeNull()
    expect(ids()).toEqual([])
  })

  it('keeps input a write did not save', () => {
    renderHook(() => useIssueTabs())
    seedWorkspaceRows(REPO, [row('a')])
    document.body.innerHTML =
      '<section data-testid="issue-detail-drawer"><textarea></textarea><button>P1</button></section>'
    open('a')
    renderHook(() => useIssueTabsRows(REPO))
    const area = document.querySelector('textarea') as HTMLTextAreaElement
    act(() => {
      area.focus()
    })
    area.value = 'unsent comment'
    act(() => {
      ;(document.querySelector('button') as HTMLButtonElement).focus()
    })
    for (const pending of [['a'], []]) {
      act(() => {
        applyBatchToRows(
          watcherBatch(REPO, { kind: 'baseline', upserts: [row('a')], pending })
        )
      })
    }
    key({ key: 'w', metaKey: true })
    expect(useIssueTabsStore.getState().confirmClose).toEqual({
      repo: REPO,
      id: 'a',
    })
  })

  it('closes a tab opened after the rows loaded once its issue goes', () => {
    renderHook(() => useIssueTabs())
    seedWorkspaceRows(REPO, [row('a'), row('b')])
    renderHook(() => useIssueTabsRows(REPO))
    act(() => {
      applyBatchToRows(
        watcherBatch(REPO, { kind: 'baseline', upserts: [row('a'), row('b')] })
      )
    })
    open('b')
    expect(ids()).toEqual(['b*'])
    act(() => {
      applyBatchToRows(
        watcherBatch(REPO, { kind: 'baseline', upserts: [row('a')] })
      )
    })
    expect(ids()).toEqual([])
  })
})
