import { describe, it, expect, beforeEach } from 'vitest'
import { useFavoritesStore } from './favorites-store'

describe('favorites store', () => {
  beforeEach(() => useFavoritesStore.setState({ byRepo: {} }))

  it('stars newest first and unstars, per workspace', () => {
    const { toggle } = useFavoritesStore.getState()
    expect(toggle('/a', 'x-1')).toBe(true)
    expect(toggle('/a', 'x-2')).toBe(true)
    expect(toggle('/b', 'y-1')).toBe(true)
    expect(useFavoritesStore.getState().byRepo['/a']).toEqual(['x-2', 'x-1'])
    expect(toggle('/a', 'x-2')).toBe(false)
    expect(useFavoritesStore.getState().byRepo).toEqual({
      '/a': ['x-1'],
      '/b': ['y-1'],
    })
    expect(localStorage.getItem('collier-favorites')).toContain('x-1')
  })
})
