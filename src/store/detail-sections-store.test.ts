import { beforeEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_OPEN_SECTIONS,
  useDetailSectionsStore,
} from './detail-sections-store'

describe('detail-sections-store', () => {
  beforeEach(() => {
    localStorage.clear()
    useDetailSectionsStore.setState({ open: { ...DEFAULT_OPEN_SECTIONS } })
  })

  it('opens description, deps and comments by default', () => {
    expect(useDetailSectionsStore.getState().open).toEqual({
      description: true,
      deps: true,
      comments: true,
      history: false,
      origin: false,
      state: false,
    })
  })

  it('toggles one section and persists the choice', () => {
    useDetailSectionsStore.getState().toggle('history')
    expect(useDetailSectionsStore.getState().open.history).toBe(true)
    const saved = JSON.parse(
      localStorage.getItem('collier-detail-sections') ?? '{}'
    )
    expect(saved.state.open.history).toBe(true)
  })

  it('fills a section missing from saved state with its default', async () => {
    localStorage.setItem(
      'collier-detail-sections',
      JSON.stringify({ state: { open: { description: false } }, version: 1 })
    )
    await useDetailSectionsStore.persist.rehydrate()
    const { open } = useDetailSectionsStore.getState()
    expect(open.description).toBe(false)
    expect(open.comments).toBe(true)
    expect(open.state).toBe(false)
  })
})
