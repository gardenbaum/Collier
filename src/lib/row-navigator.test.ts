import { describe, it, expect } from 'vitest'
import {
  activeRowNavigator,
  registerRowNavigator,
  stepRow,
} from './row-navigator'

describe('stepRow', () => {
  const ids = ['a', 'b', 'c']

  it('steps forward and back and stops at either end', () => {
    expect(stepRow(ids, 'a', 1)).toBe('b')
    expect(stepRow(ids, 'b', -1)).toBe('a')
    expect(stepRow(ids, 'c', 1)).toBe('c')
    expect(stepRow(ids, 'a', -1)).toBe('a')
  })

  it('starts at the first (forward) or last (backward) row without a cursor', () => {
    expect(stepRow(ids, null, 1)).toBe('a')
    expect(stepRow(ids, null, -1)).toBe('c')
    expect(stepRow(ids, 'gone', 1)).toBe('a')
  })

  it('returns null for an empty list', () => {
    expect(stepRow([], null, 1)).toBeNull()
  })
})

describe('registerRowNavigator', () => {
  it('keeps the latest navigator and unregisters only its own', () => {
    const first = { ids: () => ['a'], reveal: () => undefined }
    const second = { ids: () => ['b'], reveal: () => undefined }
    const offFirst = registerRowNavigator(first)
    const offSecond = registerRowNavigator(second)
    offFirst()
    expect(activeRowNavigator()).toBe(second)
    offSecond()
    expect(activeRowNavigator()).toBeNull()
  })
})
