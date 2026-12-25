import { describe, it, expect, beforeEach } from 'vitest'
import { useWorkspaceStore } from '@/store/workspace-store'
import { attachAreaMemory, goToArea, useAreaStore } from './area-store'

describe('area memory', () => {
  beforeEach(() => {
    useAreaStore.setState({ lastView: {} })
    useWorkspaceStore.setState({ activeView: 'list' })
  })

  it('opens an area at its first view, then at the last one used', () => {
    const detach = attachAreaMemory()
    expect(useAreaStore.getState().lastView.work).toBe('list')

    goToArea('plan')
    expect(useWorkspaceStore.getState().activeView).toBe('status')
    useWorkspaceStore.getState().setActiveView('graph')

    goToArea('work')
    expect(useWorkspaceStore.getState().activeView).toBe('list')
    goToArea('plan')
    expect(useWorkspaceStore.getState().activeView).toBe('graph')
    detach()
  })

  it('ignores «All projects» and repeats', () => {
    useAreaStore.getState().remember('projects')
    expect(useAreaStore.getState().lastView).toEqual({})
    useAreaStore.getState().remember('ready')
    const before = useAreaStore.getState()
    useAreaStore.getState().remember('ready')
    expect(useAreaStore.getState()).toBe(before)
  })

  it('stops recording after detaching', () => {
    const detach = attachAreaMemory()
    detach()
    useWorkspaceStore.getState().setActiveView('agents')
    expect(useAreaStore.getState().lastView.agents).toBeUndefined()
  })
})
