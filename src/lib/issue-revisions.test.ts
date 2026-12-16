import { beforeEach, describe, expect, it } from 'vitest'
import {
  beginWrite,
  deferRow,
  endWrite,
  hasWriteInFlight,
  isLatestWrite,
  markDeleted,
  resetWritesForTests,
  trackedWrites,
  wasDeleted,
} from './issue-revisions'

const CWD = '/repo'

beforeEach(() => resetWritesForTests())

describe('issue-revisions', () => {
  it('only the newest write to an issue is the latest', () => {
    const first = beginWrite(CWD, 'a')
    const second = beginWrite(CWD, 'a')
    const other = beginWrite(CWD, 'b')
    expect(isLatestWrite(CWD, 'a', first)).toBe(false)
    expect(isLatestWrite(CWD, 'a', second)).toBe(true)
    expect(isLatestWrite(CWD, 'b', other)).toBe(true)
    expect(isLatestWrite('/other', 'a', second)).toBe(false)
  })

  it('asks for a confirmed read only after the last write with a held-back row', () => {
    beginWrite(CWD, 'a')
    beginWrite(CWD, 'a')
    expect(hasWriteInFlight(CWD, 'a')).toBe(true)
    deferRow(CWD, 'a')
    expect(endWrite(CWD, 'a', false)).toBe(false)
    expect(hasWriteInFlight(CWD, 'a')).toBe(true)
    expect(endWrite(CWD, 'a', false)).toBe(true)
    expect(hasWriteInFlight(CWD, 'a')).toBe(false)
  })

  it('needs no confirmation when nothing was held back', () => {
    beginWrite(CWD, 'a')
    expect(endWrite(CWD, 'a', false)).toBe(false)
  })

  it('confirms after an unclear outcome', () => {
    beginWrite(CWD, 'a')
    expect(endWrite(CWD, 'a', true)).toBe(true)
  })

  it('never confirms (and so never resurrects) a deleted issue', () => {
    beginWrite(CWD, 'a')
    deferRow(CWD, 'a')
    markDeleted(CWD, 'a')
    expect(wasDeleted(CWD, 'a')).toBe(true)
    expect(endWrite(CWD, 'a', true)).toBe(false)
    expect(wasDeleted(CWD, 'a')).toBe(false)
  })

  it('ignores watcher rows for issues without a write', () => {
    deferRow(CWD, 'x')
    markDeleted(CWD, 'x')
    expect(hasWriteInFlight(CWD, 'x')).toBe(false)
    expect(wasDeleted(CWD, 'x')).toBe(false)
  })

  it('forgets every issue once its writes settled (D03)', () => {
    for (let i = 0; i < 500; i++) {
      const id = `c-${i % 50}`
      const seq = beginWrite(CWD, id)
      if (i % 3 === 0) deferRow(CWD, id)
      if (i % 7 === 0) markDeleted(CWD, id)
      endWrite(CWD, id, i % 5 === 0)
      // A late answer of a settled write finds nothing to apply.
      expect(isLatestWrite(CWD, id, seq)).toBe(false)
    }
    expect(trackedWrites()).toBe(0)
  })
})
