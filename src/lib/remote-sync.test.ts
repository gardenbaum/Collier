import { describe, it, expect, vi, beforeEach } from 'vitest'
import { QueryClient } from '@tanstack/react-query'
import { useSyncStore } from '@/store/sync-store'
import { useWorkspaceStore } from '@/store/workspace-store'
import { pickDefaultRemote, runSyncAction, syncErrorHint } from './remote-sync'

const { mockBdSyncRun, toastMock } = vi.hoisted(() => ({
  mockBdSyncRun: vi.fn(),
  toastMock: {
    success: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
  },
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: { bdSyncRun: mockBdSyncRun },
}))
vi.mock('sonner', () => ({ toast: toastMock }))

const ok = (outcome: string, message = '') => ({
  status: 'ok',
  data: { outcome, conflicts: [], message },
})

describe('pickDefaultRemote', () => {
  it('prefers origin, else the first remote', () => {
    const a = { name: 'mini', url: 'x', kind: 'git' as const }
    const o = { name: 'origin', url: 'y', kind: 'dolt_server' as const }
    expect(pickDefaultRemote([a, o])).toBe(o)
    expect(pickDefaultRemote([a])).toBe(a)
    expect(pickDefaultRemote([])).toBeUndefined()
    expect(pickDefaultRemote(undefined)).toBeUndefined()
  })
})

describe('syncErrorHint (Collier-g3r)', () => {
  // Error texts captured from bd 1.4 / Dolt 2.8 against real remotes.
  it.each([
    [
      "rpc error: code = Unauthenticated desc = API Authentication Failure: Access denied for user 'beads'",
      'credentials',
    ],
    [
      'git remote has no branches: cannot push to "file:///tmp/r.git"; initialize the repository with an initial branch/commit first',
      'emptyGitRemote',
    ],
    [
      'rpc error: code = Unknown desc = database not found: rt',
      'remoteDatabaseMissing',
    ],
    [
      'This usually happens when multiple agents independently initialize databases',
      'divergentHistory',
    ],
    [
      'dolt CLI not found: settling conflicts on a Dolt server needs it',
      'doltCliMissing',
    ],
    ['dial tcp 10.0.0.1:443: connect: connection refused', 'unreachable'],
  ] as const)('%s → %s', (message, hint) => {
    expect(syncErrorHint(message)).toBe(hint)
  })

  it('has no hint for an unknown failure', () => {
    expect(syncErrorHint('something else broke')).toBeUndefined()
  })
})

describe('runSyncAction', () => {
  let client: QueryClient

  beforeEach(() => {
    mockBdSyncRun.mockReset()
    Object.values(toastMock).forEach(fn => fn.mockReset())
    useSyncStore.setState({ running: {}, last: {} })
    client = new QueryClient()
  })

  it('records a successful run, toasts and refreshes bd data', async () => {
    mockBdSyncRun.mockResolvedValue(ok('ok', 'ok'))
    const invalidate = vi.spyOn(client, 'invalidateQueries')

    const record = await runSyncAction('/repo', 'sync', 'origin', client)

    expect(mockBdSyncRun).toHaveBeenCalledWith('/repo', 'sync', 'origin')
    expect(record?.outcome).toBe('ok')
    expect(useSyncStore.getState().last['/repo']?.outcome).toBe('ok')
    expect(useSyncStore.getState().running['/repo']).toBeUndefined()
    expect(toastMock.success).toHaveBeenCalledWith('Synced with the remote')
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['beads'] })
  })

  it('ignores a second run while one is in flight', async () => {
    let resolve: (v: unknown) => void = () => undefined
    mockBdSyncRun.mockReturnValue(new Promise(r => (resolve = r)))

    const first = runSyncAction('/repo', 'sync', 'origin', client)
    expect(useSyncStore.getState().running['/repo']).toBe('sync')
    expect(await runSyncAction('/repo', 'pull', 'origin', client)).toBe(
      undefined
    )
    resolve(ok('ok'))
    await first
    expect(mockBdSyncRun).toHaveBeenCalledTimes(1)
  })

  it('turns a bd error into an error record with the message', async () => {
    mockBdSyncRun.mockResolvedValue({
      status: 'error',
      error: { type: 'NonZeroExit', code: 1, stdout: '', stderr: 'auth' },
    })

    const record = await runSyncAction('/repo', 'push', 'origin', client)

    expect(record?.outcome).toBe('error')
    expect(record?.message).toContain('auth')
    expect(toastMock.error).toHaveBeenCalledTimes(1)
  })

  it('attaches a hint for a known cause and toasts it', async () => {
    mockBdSyncRun.mockResolvedValue({
      status: 'error',
      error: {
        type: 'NonZeroExit',
        code: 1,
        stdout: '',
        stderr: 'code = Unauthenticated desc = Access denied',
      },
    })

    const record = await runSyncAction('/repo', 'push', 'origin', client)

    expect(record?.hint).toBe('credentials')
    expect(toastMock.error).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        description: expect.stringContaining('.beads/.env'),
      })
    )
  })

  it('auto runs stay quiet on success and do not repeat a failure toast', async () => {
    mockBdSyncRun.mockResolvedValue(ok('ok'))
    await runSyncAction('/repo', 'sync', 'origin', client, { auto: true })
    expect(toastMock.success).not.toHaveBeenCalled()

    mockBdSyncRun.mockResolvedValue(ok('conflict', 'conflict'))
    await runSyncAction('/repo', 'sync', 'origin', client, { auto: true })
    await runSyncAction('/repo', 'sync', 'origin', client, { auto: true })
    expect(toastMock.warning).toHaveBeenCalledTimes(1)
  })

  it('the conflict toast opens the sync view', async () => {
    mockBdSyncRun.mockResolvedValue(ok('conflict'))
    await runSyncAction('/repo', 'sync', 'origin', client)

    const options = toastMock.warning.mock.calls[0]?.[1] as {
      action: { onClick: () => void }
    }
    options.action.onClick()
    expect(useWorkspaceStore.getState().activeView).toBe('sync')
  })
})
