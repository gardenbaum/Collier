import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    trace: vi.fn(),
  },
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    watcherRefresh: vi.fn(),
    watcherPosition: vi.fn(),
    watcherResync: vi.fn(),
  },
}))

import { commands } from '@/lib/tauri-bindings'
import { useWorkspaceStore } from '@/store/workspace-store'
import {
  POSITION_SETTLE_MS,
  useBeadsInvalidation,
} from './useBeadsInvalidation'
import { receiveBatch, resetWatcherSyncForTests } from '@/lib/watcher-sync'
import type { WatcherBatch } from '@/lib/bindings'

const REPO = '/repo'

function renderWithClient(qc: QueryClient) {
  return renderHook(() => useBeadsInvalidation(), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    ),
  })
}

/** A query client holding one entry per key, all fresh. */
function seeded(keys: unknown[][]): QueryClient {
  const qc = new QueryClient()
  for (const key of keys) qc.setQueryData(key, [])
  return qc
}

const stale = (qc: QueryClient, key: unknown[]) =>
  qc.getQueryState(key)?.isInvalidated ?? false

const KEYS = [
  ['beads', 'rows', REPO],
  ['beads', 'list', REPO, { issueType: ['gate'] }],
  ['beads', 'show', REPO, 'a'],
  ['beads', 'sync-status', REPO],
  ['beads', 'worktrees', REPO],
  ['beads', 'gates', REPO, false],
  ['beads', 'provenance', REPO, 'a'],
  ['beads', 'repos', REPO],
  ['beads', 'rows', '/other'],
]

beforeEach(() => {
  vi.mocked(commands.watcherRefresh).mockReset()
  vi.mocked(commands.watcherPosition).mockReset().mockResolvedValue(null)
  vi.mocked(commands.watcherResync).mockReset().mockResolvedValue(true)
  resetWatcherSyncForTests()
  useWorkspaceStore.setState({ repoPath: REPO })
})

describe('useBeadsInvalidation', () => {
  it('asks the watcher to read and refetches only what it cannot see', async () => {
    vi.mocked(commands.watcherRefresh).mockResolvedValue(true)
    const qc = seeded(KEYS)
    renderWithClient(qc)

    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })

    expect(commands.watcherRefresh).toHaveBeenCalledWith(REPO)
    await waitFor(() =>
      expect(stale(qc, ['beads', 'sync-status', REPO])).toBe(true)
    )
    expect(stale(qc, ['beads', 'worktrees', REPO])).toBe(true)
    expect(stale(qc, ['beads', 'gates', REPO, false])).toBe(true)
    expect(stale(qc, ['beads', 'provenance', REPO, 'a'])).toBe(true)
    expect(stale(qc, ['beads', 'repos', REPO])).toBe(true)
    expect(stale(qc, ['beads', 'list', REPO, { issueType: ['gate'] }])).toBe(
      true
    )
    expect(stale(qc, ['beads', 'rows', REPO])).toBe(false)
    expect(stale(qc, ['beads', 'show', REPO, 'a'])).toBe(false)
    // Other workspaces are marked stale for their next mount.
    expect(stale(qc, ['beads', 'rows', '/other'])).toBe(true)
  })

  it('refetches the whole workspace when no watcher covers it', async () => {
    vi.mocked(commands.watcherRefresh).mockResolvedValue(false)
    const qc = seeded(KEYS)
    renderWithClient(qc)

    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })

    await waitFor(() => expect(stale(qc, ['beads', 'rows', REPO])).toBe(true))
    expect(stale(qc, ['beads', 'show', REPO, 'a'])).toBe(true)
  })

  const baseline = (revision: number): WatcherBatch => ({
    repoPath: REPO,
    session: 1,
    revision,
    kind: 'baseline',
    upserts: [],
    created: [],
    deleted: [],
    pending: [],
    activity: [],
    categories: {
      rows: false,
      dependencies: false,
      labels: false,
      comments: false,
      store: false,
    },
  })
  const applied = (revision: number) =>
    receiveBatch(baseline(revision), {
      apply: () => undefined,
      resync: () => Promise.resolve(),
    })
  const wait = (ms: number) =>
    act(() => new Promise<void>(resolve => setTimeout(resolve, ms)))

  it('asks for the snapshot when the last batch never arrived', async () => {
    vi.mocked(commands.watcherRefresh).mockResolvedValue(true)
    vi.mocked(commands.watcherPosition).mockResolvedValue({
      session: 1,
      revision: 2,
    })
    await applied(1)
    renderWithClient(seeded(KEYS))

    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })

    expect(commands.watcherPosition).toHaveBeenCalledWith(REPO)
    // Not before the batch had its time to arrive.
    expect(commands.watcherResync).not.toHaveBeenCalled()
    await wait(POSITION_SETTLE_MS + 50)
    expect(commands.watcherResync).toHaveBeenCalledWith(REPO)
  })

  it('asks for nothing when the frontend is level with the watcher', async () => {
    vi.mocked(commands.watcherRefresh).mockResolvedValue(true)
    vi.mocked(commands.watcherPosition).mockResolvedValue({
      session: 1,
      revision: 1,
    })
    await applied(1)
    renderWithClient(seeded(KEYS))

    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    await wait(POSITION_SETTLE_MS + 50)

    expect(commands.watcherResync).not.toHaveBeenCalled()
  })

  it('stops refetching on focus after unmount', async () => {
    const qc = new QueryClient()
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries')
    const { unmount } = renderWithClient(qc)

    unmount()
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })

    expect(invalidateSpy).not.toHaveBeenCalled()
    expect(commands.watcherRefresh).not.toHaveBeenCalled()
  })
})
