import { describe, it, expect } from 'vitest'
import { WORKSPACE_VIEWS } from '@/store/workspace-store'
import { AREA_IDS, AREA_VIEWS, areaOf } from './navigation'

describe('navigation areas', () => {
  it('puts every view except «All projects» in exactly one area', () => {
    for (const view of WORKSPACE_VIEWS) {
      const areas = AREA_IDS.filter(area => AREA_VIEWS[area].includes(view))
      expect(areas.length, view).toBe(view === 'projects' ? 0 : 1)
    }
  })

  it('maps views to their area', () => {
    expect(areaOf('list')).toBe('work')
    expect(areaOf('graph')).toBe('plan')
    expect(areaOf('swarm')).toBe('agents')
    expect(areaOf('safety')).toBe('repository')
    expect(areaOf('raw')).toBe('tools')
    expect(areaOf('projects')).toBeNull()
  })
})
