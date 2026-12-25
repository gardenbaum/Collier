import { describe, it, expect, beforeEach } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useWorkspaceStore } from '@/store/workspace-store'
import { useHistoryStore } from '@/store/history-store'
import { historyStepOf, useHistoryNavigation } from './use-history-navigation'

const key = (init: KeyboardEventInit, target?: HTMLElement) => {
  const event = new KeyboardEvent('keydown', init)
  if (target) Object.defineProperty(event, 'target', { value: target })
  return event
}

describe('historyStepOf', () => {
  it('reads Cmd/Ctrl+[ and ] by physical key', () => {
    expect(historyStepOf(key({ metaKey: true, code: 'BracketLeft' }))).toBe(-1)
    expect(historyStepOf(key({ ctrlKey: true, code: 'BracketRight' }))).toBe(1)
    // Swiss German: the key types ü, the code stays BracketLeft.
    expect(
      historyStepOf(key({ ctrlKey: true, key: 'ü', code: 'BracketLeft' }))
    ).toBe(-1)
    expect(
      historyStepOf(key({ ctrlKey: true, shiftKey: true, code: 'BracketLeft' }))
    ).toBeNull()
  })

  it('reads Alt+arrows, except in a text field', () => {
    expect(historyStepOf(key({ altKey: true, key: 'ArrowLeft' }))).toBe(-1)
    expect(historyStepOf(key({ altKey: true, key: 'ArrowRight' }))).toBe(1)
    const input = document.createElement('input')
    expect(
      historyStepOf(key({ altKey: true, key: 'ArrowLeft' }, input))
    ).toBeNull()
    expect(historyStepOf(key({ key: 'ArrowLeft' }))).toBeNull()
    expect(
      historyStepOf(
        key(
          { altKey: true, key: 'ArrowLeft' },
          document.createElement('textarea')
        )
      )
    ).toBeNull()
    const editable = document.createElement('div')
    Object.defineProperty(editable, 'isContentEditable', { value: true })
    expect(
      historyStepOf(key({ altKey: true, key: 'ArrowRight' }, editable))
    ).toBeNull()
    expect(
      historyStepOf(
        key({ altKey: true, key: 'ArrowRight' }, document.createElement('div'))
      )
    ).toBe(1)
    expect(historyStepOf(key({ altKey: true, key: 'ArrowUp' }))).toBeNull()
    // A board card moves with Alt+arrows itself.
    const card = document.createElement('button')
    card.setAttribute('data-owns-alt-arrows', '')
    expect(
      historyStepOf(key({ altKey: true, key: 'ArrowLeft' }, card))
    ).toBeNull()
    expect(historyStepOf(key({ ctrlKey: true, code: 'KeyA' }))).toBeNull()
  })
})

describe('useHistoryNavigation', () => {
  const REPO = '/tmp/hist'

  beforeEach(() => {
    useHistoryStore.setState({
      byRepo: {
        [REPO]: {
          entries: [
            { view: 'list', issueId: null },
            { view: 'ready', issueId: 'a-1' },
          ],
          index: 1,
        },
      },
    })
    useWorkspaceStore.setState({
      repoPath: REPO,
      activeView: 'ready',
      selectedIssueId: 'a-1',
    })
  })

  it('steps on keys and mouse buttons, not when a control took the key', () => {
    const { unmount } = renderHook(() => useHistoryNavigation())
    const owned = new KeyboardEvent('keydown', {
      altKey: true,
      key: 'ArrowLeft',
      bubbles: true,
      cancelable: true,
    })
    owned.preventDefault()
    document.dispatchEvent(owned)
    expect(useWorkspaceStore.getState().activeView).toBe('ready')

    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        altKey: true,
        key: 'ArrowLeft',
        bubbles: true,
        cancelable: true,
      })
    )
    expect(useWorkspaceStore.getState().activeView).toBe('list')
    expect(useWorkspaceStore.getState().selectedIssueId).toBeNull()

    window.dispatchEvent(new MouseEvent('mouseup', { button: 4 }))
    expect(useWorkspaceStore.getState().selectedIssueId).toBe('a-1')
    window.dispatchEvent(new MouseEvent('mouseup', { button: 3 }))
    expect(useWorkspaceStore.getState().activeView).toBe('list')
    window.dispatchEvent(new MouseEvent('mouseup', { button: 0 }))
    expect(useWorkspaceStore.getState().activeView).toBe('list')
    unmount()
  })
})
