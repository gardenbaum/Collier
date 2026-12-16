import { describe, expect, it, beforeEach } from 'vitest'
import {
  initials,
  orderPaths,
  useWorkspacePrefsStore,
} from './workspace-prefs-store'

beforeEach(() => {
  useWorkspacePrefsStore.setState({ byPath: {}, order: [] })
})

describe('workspace prefs', () => {
  it('derives initials from folder names', () => {
    expect(initials('my-app')).toBe('MA')
    expect(initials('collier')).toBe('CO')
    expect(initials('beads_ui.v2')).toBe('BU')
  })

  it('orders known paths first and keeps the rest in list order', () => {
    expect(orderPaths(['/a', '/b', '/c'], ['/c', '/x'])).toEqual([
      '/c',
      '/a',
      '/b',
    ])
  })

  it('stores trimmed name and emoji and drops empty values', () => {
    const { setPref } = useWorkspacePrefsStore.getState()
    setPref('/a', { name: '  Work ', emoji: '🚀' })
    expect(useWorkspacePrefsStore.getState().byPath['/a']).toEqual({
      name: 'Work',
      emoji: '🚀',
    })
    setPref('/a', { name: ' ', emoji: '' })
    expect(useWorkspacePrefsStore.getState().byPath['/a']).toEqual({})
  })

  it('moves a workspace within the visible list and stops at the ends', () => {
    const { move } = useWorkspacePrefsStore.getState()
    const visible = ['/a', '/b', '/c']
    move('/c', -1, visible)
    expect(useWorkspacePrefsStore.getState().order).toEqual(['/a', '/c', '/b'])
    move('/a', -1, visible)
    expect(useWorkspacePrefsStore.getState().order).toEqual(['/a', '/c', '/b'])
    move('/a', 1, visible)
    expect(useWorkspacePrefsStore.getState().order).toEqual(['/c', '/a', '/b'])
  })
})
