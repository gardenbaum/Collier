import { describe, it, expect, beforeEach } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useWorkspaceStore } from '@/store/workspace-store'
import {
  attachHistory,
  COALESCE_MS,
  HISTORY_LIMIT,
  navigateHistory,
  useHistoryReach,
  useHistoryStore,
} from './history-store'

const REPO = '/tmp/repo'

describe('history store', () => {
  beforeEach(() => {
    useHistoryStore.setState({ byRepo: {}, _lastAt: 0 })
    useWorkspaceStore.setState({
      repoPath: REPO,
      activeView: 'list',
      selectedIssueId: null,
      selectedRowId: null,
    })
  })

  it('records view and issue changes and walks back and forward', () => {
    let now = 0
    const detach = attachHistory(() => now)
    now = 5000
    useWorkspaceStore.getState().openIssue('a-1')
    now = 10000
    useWorkspaceStore.getState().setActiveView('ready')
    expect(useHistoryStore.getState().byRepo[REPO]?.entries).toEqual([
      { view: 'list', issueId: null },
      { view: 'list', issueId: 'a-1' },
      { view: 'ready', issueId: 'a-1' },
    ])

    expect(navigateHistory(-1)).toBe(true)
    expect(useWorkspaceStore.getState().activeView).toBe('list')
    expect(useWorkspaceStore.getState().selectedIssueId).toBe('a-1')
    expect(navigateHistory(-1)).toBe(true)
    expect(useWorkspaceStore.getState().selectedIssueId).toBeNull()
    expect(navigateHistory(-1)).toBe(false)
    expect(navigateHistory(1)).toBe(true)
    expect(useWorkspaceStore.getState().selectedIssueId).toBe('a-1')
    // Applying an entry records nothing new.
    expect(useHistoryStore.getState().byRepo[REPO]?.entries).toHaveLength(3)
    detach()
  })

  it('folds a burst of issue changes in one view into one entry', () => {
    let now = 0
    const detach = attachHistory(() => now)
    now = 5000
    useWorkspaceStore.getState().openIssue('a-1')
    for (const id of ['a-2', 'a-3', 'a-4']) {
      now += COALESCE_MS / 4
      useWorkspaceStore.getState().openIssue(id)
    }
    now += COALESCE_MS * 2
    useWorkspaceStore.getState().openIssue('a-9')
    expect(
      useHistoryStore.getState().byRepo[REPO]?.entries.map(e => e.issueId)
    ).toEqual([null, 'a-4', 'a-9'])
    detach()
  })

  it('drops forward entries on a new step and keeps at most the limit', () => {
    const { record } = useHistoryStore.getState()
    for (let i = 0; i < HISTORY_LIMIT + 5; i++) {
      record(REPO, { view: 'list', issueId: `x-${i}` }, i * 10_000)
    }
    const history = useHistoryStore.getState().byRepo[REPO]
    expect(history?.entries).toHaveLength(HISTORY_LIMIT)
    expect(history?.entries[0]?.issueId).toBe('x-5')

    useHistoryStore.getState().step(REPO, -1)
    useHistoryStore.getState().step(REPO, -1)
    record(REPO, { view: 'blocked', issueId: null }, 10_000_000)
    const after = useHistoryStore.getState().byRepo[REPO]
    expect(after?.entries.at(-1)).toEqual({ view: 'blocked', issueId: null })
    expect(after?.entries).toHaveLength(HISTORY_LIMIT - 1)
    expect(after?.index).toBe(HISTORY_LIMIT - 2)
  })

  it('keeps one history per workspace and matches it on a switch back', () => {
    let now = 0
    const detach = attachHistory(() => now)
    now = 5000
    useWorkspaceStore.getState().openIssue('a-1')
    now = 10000
    useWorkspaceStore.setState({
      repoPath: '/tmp/other',
      selectedIssueId: null,
    })
    expect(useHistoryStore.getState().byRepo['/tmp/other']?.entries).toEqual([
      { view: 'list', issueId: null },
    ])
    // Back in the first workspace the detail is closed: that is the
    // current entry, and Back reopens the issue.
    now = 15000
    useWorkspaceStore.setState({ repoPath: REPO })
    expect(useHistoryStore.getState().byRepo[REPO]?.entries).toEqual([
      { view: 'list', issueId: null },
      { view: 'list', issueId: 'a-1' },
      { view: 'list', issueId: null },
    ])
    expect(navigateHistory(-1)).toBe(true)
    expect(useWorkspaceStore.getState().selectedIssueId).toBe('a-1')
    detach()
  })

  it('does not fold a new open into the entry Back returned to', () => {
    let now = 0
    const detach = attachHistory(() => now)
    now = 5000
    useWorkspaceStore.getState().openIssue('a-1')
    now = 10000
    useWorkspaceStore.getState().openIssue('b-1')
    now = 10100
    navigateHistory(-1)
    now = 10200
    useWorkspaceStore.getState().openIssue('c-1')
    expect(
      useHistoryStore.getState().byRepo[REPO]?.entries.map(e => e.issueId)
    ).toEqual([null, 'a-1', 'c-1'])
    detach()
  })

  it('persists only the entries', () => {
    useHistoryStore
      .getState()
      .record(REPO, { view: 'list', issueId: 'a-1' }, 1234)
    const stored = JSON.parse(
      localStorage.getItem('collier-history') ?? '{}'
    ) as { state: Record<string, unknown> }
    expect(Object.keys(stored.state)).toEqual(['byRepo'])
  })

  it('tells whether back and forward are possible', () => {
    const none = renderHook(() => useHistoryReach(null))
    expect(none.result.current).toEqual({ back: false, forward: false })
    const empty = renderHook(() => useHistoryReach(REPO))
    expect(empty.result.current).toEqual({ back: false, forward: false })
    useHistoryStore.setState({
      byRepo: {
        [REPO]: {
          entries: [
            { view: 'list', issueId: null },
            { view: 'ready', issueId: null },
            { view: 'blocked', issueId: null },
          ],
          index: 1,
        },
      },
    })
    const both = renderHook(() => useHistoryReach(REPO))
    expect(both.result.current).toEqual({ back: true, forward: true })
  })

  it('does nothing without a workspace or history', () => {
    useWorkspaceStore.setState({ repoPath: null })
    expect(navigateHistory(-1)).toBe(false)
    const detach = attachHistory(() => 0)
    useWorkspaceStore.getState().setActiveView('ready')
    expect(useHistoryStore.getState().byRepo).toEqual({})
    // A switch to what the history already shows adds nothing.
    useHistoryStore.getState().record(REPO, { view: 'ready', issueId: null }, 0)
    useWorkspaceStore.setState({ repoPath: REPO })
    expect(useHistoryStore.getState().byRepo[REPO]?.entries).toHaveLength(1)
    expect(useHistoryStore.getState().step('/nowhere', 1)).toBeNull()
    // The same entry twice is one entry.
    useHistoryStore.getState().record(REPO, { view: 'ready', issueId: null }, 5)
    expect(useHistoryStore.getState().byRepo[REPO]?.entries).toHaveLength(1)
    detach()
  })
})
