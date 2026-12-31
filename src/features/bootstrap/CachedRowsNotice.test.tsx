import { afterEach, describe, expect, it } from 'vitest'
import { act, render, screen } from '@/test/test-utils'
import { CachedRowsNotice } from './CachedRowsNotice'
import {
  applyBatchToRows,
  dropWorkspaceRows,
  seedRows,
} from '@/lib/workspace-rows'
import { issueRow } from '@/test/issue-rows'
import { watcherBatch } from '@/test/workspace-rows'

const CWD = '/ws/cached-notice'
const row = (id: string) => issueRow({ id, title: id })

afterEach(() => {
  dropWorkspaceRows(CWD)
})

describe('CachedRowsNotice', () => {
  it('shows while the rows come from the start cache only', () => {
    render(<CachedRowsNotice cwd={CWD} />)
    expect(screen.queryByTestId('cached-rows-notice')).toBeNull()
    act(() => {
      seedRows(CWD, [row('a-1')], 0, '2026-12-26T10:00:00Z')
    })
    expect(screen.getByTestId('cached-rows-notice')).toBeInTheDocument()
    act(() => {
      seedRows(CWD, [row('a-1')], 0)
    })
    expect(screen.queryByTestId('cached-rows-notice')).toBeNull()
  })

  it('never lays cached rows over rows that are loaded', () => {
    seedRows(CWD, [row('a-1')], 0)
    expect(seedRows(CWD, [row('old')], 0, '2026-12-26T10:00:00Z')).toBe(false)
    render(<CachedRowsNotice cwd={CWD} />)
    expect(screen.queryByTestId('cached-rows-notice')).toBeNull()
  })

  it('goes with the first watcher batch', () => {
    seedRows(CWD, [row('a-1')], 0, '2026-12-26T10:00:00Z')
    render(<CachedRowsNotice cwd={CWD} />)
    expect(screen.getByTestId('cached-rows-notice')).toBeInTheDocument()
    act(() => {
      applyBatchToRows(
        watcherBatch(CWD, { kind: 'baseline', upserts: [row('a-1')] })
      )
    })
    expect(screen.queryByTestId('cached-rows-notice')).toBeNull()
  })
})
