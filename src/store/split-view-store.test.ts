import { beforeEach, describe, expect, it } from 'vitest'
import { useIssueFilterStore } from './issue-filter-store'
import { useIssueLayoutStore } from './issue-layout-store'
import {
  attachSplitWorkspaces,
  liveHalfState,
  splitOf,
  useSplitViewStore,
} from './split-view-store'
import { useWorkspaceStore } from './workspace-store'

const REPO = '/tmp/split'
const split = () => splitOf(useSplitViewStore.getState(), REPO)

beforeEach(() => {
  localStorage.clear()
  useSplitViewStore.setState({ byWorkspace: {} })
  useWorkspaceStore.setState({ repoPath: REPO, activeView: 'list' })
  useIssueFilterStore.getState().clearAll()
  useIssueLayoutStore.setState({ layout: 'list', boardGroup: 'none' })
})

describe('split view store', () => {
  it('splits into the same view in the other layout and joins again', () => {
    useIssueFilterStore.getState().toggleStatus('open')
    useSplitViewStore.getState().toggle(REPO)
    expect(split()?.active).toBe('left')
    expect(split()?.other.layout).toBe('board')
    expect(split()?.other.filter.status).toEqual(['open'])
    useIssueLayoutStore.setState({ layout: 'board' })
    useSplitViewStore.getState().toggle(REPO)
    expect(split()).toBeNull()
    useSplitViewStore.getState().toggle(REPO)
    expect(split()?.other.layout).toBe('list')
  })

  it('swaps the live state with the other half on activate', () => {
    useSplitViewStore.getState().toggle(REPO)
    useWorkspaceStore.getState().setActiveView('ready')
    useIssueFilterStore.getState().toggleStatus('blocked')
    useSplitViewStore.getState().activate(REPO, 'right')
    expect(split()?.active).toBe('right')
    expect(useWorkspaceStore.getState().activeView).toBe('list')
    expect(useIssueLayoutStore.getState().layout).toBe('board')
    expect(useIssueFilterStore.getState().status).toEqual([])
    expect(split()?.other.view).toBe('ready')
    expect(split()?.other.filter.status).toEqual(['blocked'])

    useSplitViewStore.getState().activate(REPO, 'right')
    expect(split()?.active).toBe('right')
    useSplitViewStore.getState().activate(REPO, 'left')
    expect(liveHalfState().view).toBe('ready')
    expect(useIssueFilterStore.getState().status).toEqual(['blocked'])
  })

  it('does nothing to activate without a split, and keeps workspaces apart', () => {
    useSplitViewStore.getState().activate(REPO, 'right')
    expect(split()).toBeNull()
    useSplitViewStore.getState().toggle(REPO)
    expect(splitOf(useSplitViewStore.getState(), '/other')).toBeNull()
    expect(splitOf(useSplitViewStore.getState(), null)).toBeNull()
  })

  it('brings back the active half after a visit to another workspace', () => {
    const detach = attachSplitWorkspaces()
    useSplitViewStore.getState().toggle(REPO)
    useWorkspaceStore.getState().setActiveView('ready')
    useWorkspaceStore.setState({ repoPath: '/tmp/other' })
    useWorkspaceStore.getState().setActiveView('blocked')
    useIssueLayoutStore.setState({ layout: 'board', boardGroup: 'assignee' })
    useWorkspaceStore.setState({ repoPath: REPO })
    expect(useWorkspaceStore.getState().activeView).toBe('ready')
    expect(useIssueLayoutStore.getState().layout).toBe('list')
    expect(useIssueLayoutStore.getState().boardGroup).toBe('none')
    // A workspace without a split, or no workspace, changes nothing.
    useWorkspaceStore.setState({ repoPath: null })
    useWorkspaceStore.setState({ activeView: 'list' })
    expect(useWorkspaceStore.getState().activeView).toBe('list')
    detach()
  })
})
