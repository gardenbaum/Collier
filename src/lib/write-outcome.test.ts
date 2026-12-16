import { describe, it, expect, vi, beforeEach } from 'vitest'
import { QueryClient } from '@tanstack/react-query'
import {
  handleUnclearWrite,
  isUnclearWrite,
  reconcileWorkspace,
} from './write-outcome'

const { mockWatcherRefresh, mockToast } = vi.hoisted(() => ({
  mockWatcherRefresh: vi.fn(),
  mockToast: { warning: vi.fn() },
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: { watcherRefresh: mockWatcherRefresh },
}))
vi.mock('sonner', () => ({ toast: mockToast }))

const unclear = { type: 'WriteUnclear', repo_path: '/repo', reason: 'timeout' }

function seeded(): QueryClient {
  const client = new QueryClient()
  client.setQueryData(['beads', 'list', '/repo', {}], [])
  client.setQueryData(['beads', 'list', '/repo', { status: 'open' }], [])
  client.setQueryData(['beads', 'show', '/repo', 'a-1'], null)
  client.setQueryData(['beads', 'list', '/other', {}], [])
  return client
}

function invalidated(client: QueryClient): string[] {
  return client
    .getQueryCache()
    .getAll()
    .filter(q => q.state.isInvalidated)
    .map(q => JSON.stringify(q.queryKey))
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('isUnclearWrite', () => {
  it('only matches the WriteUnclear variant', () => {
    expect(isUnclearWrite(unclear)).toBe(true)
    expect(isUnclearWrite({ type: 'Timeout', seconds: 1 })).toBe(false)
    expect(isUnclearWrite(null)).toBe(false)
    expect(isUnclearWrite('WriteUnclear')).toBe(false)
  })
})

describe('reconcileWorkspace', () => {
  it('leaves the unfiltered dataset to the watcher when one runs', async () => {
    mockWatcherRefresh.mockResolvedValue(true)
    const client = seeded()
    await reconcileWorkspace(client, '/repo')
    expect(mockWatcherRefresh).toHaveBeenCalledWith('/repo')
    expect(invalidated(client).sort()).toEqual([
      '["beads","list","/repo",{"status":"open"}]',
      '["beads","show","/repo","a-1"]',
    ])
  })

  it('refetches every view of the workspace without a watcher', async () => {
    mockWatcherRefresh.mockRejectedValue(new Error('no ipc'))
    const client = seeded()
    await reconcileWorkspace(client, '/repo')
    expect(invalidated(client).sort()).toEqual([
      '["beads","list","/repo",{"status":"open"}]',
      '["beads","list","/repo",{}]',
      '["beads","show","/repo","a-1"]',
    ])
  })
})

describe('handleUnclearWrite', () => {
  it('ignores other errors', () => {
    handleUnclearWrite(seeded(), { type: 'Timeout', seconds: 1 })
    expect(mockToast.warning).not.toHaveBeenCalled()
    expect(mockWatcherRefresh).not.toHaveBeenCalled()
  })

  it('reconciles and offers to check again', async () => {
    mockWatcherRefresh.mockResolvedValue(false)
    const client = seeded()
    handleUnclearWrite(client, unclear)
    expect(mockToast.warning).toHaveBeenCalledTimes(1)
    const options = mockToast.warning.mock.calls[0]?.[1] as {
      action: { onClick: () => void }
    }
    options.action.onClick()
    await vi.waitFor(() => expect(mockWatcherRefresh).toHaveBeenCalledTimes(2))
  })
})
