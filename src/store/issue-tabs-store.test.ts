import { beforeEach, describe, expect, it } from 'vitest'
import { MAX_FIXED_TABS, tabsOf, useIssueTabsStore } from './issue-tabs-store'

const REPO = '/tmp/tabs'
const store = () => useIssueTabsStore.getState()
const tabs = () => tabsOf(store(), REPO)
const ids = () => tabs().tabs.map(tab => `${tab.id}${tab.preview ? '*' : ''}`)

beforeEach(() => {
  localStorage.clear()
  useIssueTabsStore.setState({ byWorkspace: {}, confirmClose: null })
})

describe('issue tabs store', () => {
  it('shows browsed issues in one preview tab', () => {
    store().show(REPO, 'a')
    store().show(REPO, 'b')
    store().show(REPO, 'c')
    expect(ids()).toEqual(['c*'])
    expect(tabs().active).toBe('c')
  })

  it('keeps fixed tabs and adds the preview after them', () => {
    store().show(REPO, 'a')
    store().pin(REPO, 'a')
    store().show(REPO, 'b')
    expect(ids()).toEqual(['a', 'b*'])
    store().show(REPO, 'a')
    expect(ids()).toEqual(['a', 'b*'])
    expect(tabs().active).toBe('a')
  })

  it('pins an issue without a tab, and pinning twice changes nothing', () => {
    store().pin(REPO, 'x')
    const before = tabs()
    store().pin(REPO, 'x')
    expect(tabs()).toBe(before)
    expect(ids()).toEqual(['x'])
  })

  it('opens a fixed tab in the background without showing it', () => {
    store().show(REPO, 'a')
    store().openInBackground(REPO, 'b')
    store().openInBackground(REPO, 'b')
    expect(ids()).toEqual(['a*', 'b'])
    expect(tabs().active).toBe('a')
  })

  it('closes the least recently used fixed tab, never the active one', () => {
    let now = 1000
    const realNow = Date.now
    Date.now = () => now++
    try {
      store().show(REPO, 'active')
      store().pin(REPO, 'active')
      for (let i = 0; i < MAX_FIXED_TABS - 1; i++) store().pin(REPO, `t${i}`)
      expect(tabs().tabs).toHaveLength(MAX_FIXED_TABS)
      // `active` is the oldest, but it is the one on screen.
      store().pin(REPO, 'new')
      expect(tabs().tabs).toHaveLength(MAX_FIXED_TABS)
      expect(ids()).toContain('active')
      expect(ids()).not.toContain('t0')
      expect(ids()).toContain('new')
    } finally {
      Date.now = realNow
    }
  })

  it('closes a tab and names the one to show next', () => {
    store().pin(REPO, 'a')
    store().pin(REPO, 'b')
    store().pin(REPO, 'c')
    store().show(REPO, 'b')
    expect(store().close(REPO, 'b')).toBe('c')
    expect(tabs().active).toBe('c')
    expect(store().close(REPO, 'a')).toBeNull()
    expect(store().close(REPO, 'c')).toBeNull()
    expect(tabs().active).toBeNull()
    expect(store().close(REPO, 'missing')).toBeNull()
  })

  it('reopens closed tabs newest first, skipping ones open again', () => {
    store().pin(REPO, 'a')
    store().pin(REPO, 'b')
    store().close(REPO, 'a')
    store().close(REPO, 'b')
    store().pin(REPO, 'b')
    expect(store().takeClosed(REPO)).toBe('a')
    expect(store().takeClosed(REPO)).toBeNull()
  })

  it('moves a tab to the new id of a renamed issue', () => {
    store().pin(REPO, 'old')
    store().show(REPO, 'old')
    store().close(REPO, 'old')
    store().pin(REPO, 'old')
    store().show(REPO, 'old')
    store().rename(REPO, 'old', 'new')
    expect(ids()).toEqual(['new'])
    expect(tabs().active).toBe('new')
    expect(tabs().closed).toEqual(['new'])
    store().rename(REPO, 'other', 'x')
    expect(tabs().active).toBe('new')
  })

  it('prunes tabs of issues that are gone', () => {
    store().pin(REPO, 'a')
    store().pin(REPO, 'b')
    store().show(REPO, 'b')
    expect(store().prune(REPO, () => true)).toEqual([])
    expect(store().prune(REPO, id => id !== 'b')).toEqual(['b'])
    expect(ids()).toEqual(['a'])
    expect(tabs().active).toBeNull()
    store().show(REPO, 'a')
    store().prune(REPO, id => id !== 'zzz')
    expect(tabs().active).toBe('a')
  })

  it('keeps workspaces apart and persists only the tabs', () => {
    store().pin(REPO, 'a')
    store().setConfirmClose({ repo: REPO, id: 'a' })
    expect(tabsOf(store(), '/other').tabs).toEqual([])
    expect(tabsOf(store(), null).tabs).toEqual([])
    const saved = JSON.parse(localStorage.getItem('collier-issue-tabs') ?? '{}')
    expect(saved.state.byWorkspace[REPO].tabs[0].id).toBe('a')
    expect(saved.state.confirmClose).toBeUndefined()
  })
})
