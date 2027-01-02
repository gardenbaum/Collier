/**
 * Tests for SyncStatusView — Dolt sync status and sync actions.
 *
 * Contract:
 *   - On open only the local `bdSyncStatus` runs: branch, short commit,
 *     uncommitted issue changes, last auto-push, configured remotes
 *     marked "not checked".
 *   - The network-bound `bdSyncCheckRemotes` runs only from the "Check
 *     remotes" button — never on mount, never on a `beads` invalidation
 *     (window focus / watcher / data reset) — and then fills in
 *     ahead / behind, conflicts and reachability per remote.
 *   - No remote → empty state; bd failures → error states.
 *   - Storage line names embedded Dolt or the SQL server; remotes carry
 *     their kind (git, Dolt server, …).
 *   - Sync / Pull / Push per remote run `bdSyncRun`; a conflict on
 *     embedded storage offers keep-local / take-remote, which then
 *     syncs again.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, waitFor, fireEvent } from '@testing-library/react'
import { render as rtlRender } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nextProvider } from 'react-i18next'
import i18n from '@/i18n/config'
import { render } from '@/test/test-utils'
import type { RemoteCheck, SyncRemote, SyncStatus } from '@/lib/bindings'
import { useSyncStore } from '@/store/sync-store'
import { SyncStatusView } from './SyncStatusView'

const { mockBdSyncStatus, mockBdSyncCheckRemotes, mockBdSyncRun } = vi.hoisted(
  () => ({
    mockBdSyncStatus: vi.fn(),
    mockBdSyncCheckRemotes: vi.fn(),
    mockBdSyncRun: vi.fn(),
  })
)

vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    bdSyncStatus: mockBdSyncStatus,
    bdSyncCheckRemotes: mockBdSyncCheckRemotes,
    bdSyncRun: mockBdSyncRun,
    bdConnection: () =>
      Promise.resolve({
        status: 'ok',
        data: {
          connected: true,
          url: 'http://127.0.0.1:47990',
          protocol: 'v0',
          projectId: 'p',
          authActive: 'none',
          authRungs: [],
          reachable: true,
          error: null,
        },
      }),
    loadPreferences: vi.fn().mockResolvedValue({
      status: 'ok',
      data: {
        theme: 'system',
        recent_repos: [],
        auto_sync_minutes: 5,
      },
    }),
  },
}))

function remote(name: string): SyncRemote {
  return { name, url: `https://dolt.example/${name}`, kind: 'dolt_server' }
}

function check(overrides: Partial<RemoteCheck> & { name: string }) {
  return {
    url: `https://dolt.example/${overrides.name}`,
    ahead: 0,
    behind: 0,
    hasConflicts: false,
    reachable: true,
    reachError: null,
    ...overrides,
  } satisfies RemoteCheck
}

function status(overrides: Partial<SyncStatus> = {}) {
  return {
    branch: 'main',
    commit: 'as6243rndcve2efl2t6oerl7ogqh1pj2',
    uncommittedIssues: 0,
    remotes: [remote('origin')],
    lastPush: '2026-12-10T21:05:22Z',
    storage: {
      mode: 'embedded',
      serverHost: null,
      serverPort: null,
      database: 'Collier',
      httpUrl: null,
    },
    ...overrides,
  } satisfies SyncStatus
}

describe('SyncStatusView', () => {
  beforeEach(() => {
    mockBdSyncStatus.mockReset()
    mockBdSyncCheckRemotes.mockReset()
    mockBdSyncRun.mockReset()
    useSyncStore.setState({ running: {}, last: {} })
  })

  it('shows the local status on open without contacting remotes', async () => {
    mockBdSyncStatus.mockResolvedValue({
      status: 'ok',
      data: status({ uncommittedIssues: 2 }),
    })

    render(<SyncStatusView cwd="/repo" />)

    await waitFor(() => {
      expect(screen.getByTestId('sync-summary')).toBeInTheDocument()
    })
    expect(mockBdSyncStatus).toHaveBeenCalledWith('/repo')
    expect(screen.getByTestId('sync-branch').textContent).toBe('main')
    expect(screen.getByTestId('sync-commit').textContent).toBe('as6243rn')
    expect(screen.getByTestId('sync-pending').textContent).toBe(
      '2 issues changed'
    )
    const time = screen.getByTestId('sync-last-push').querySelector('time')
    expect(time?.getAttribute('datetime')).toBe('2026-12-10T21:05:22Z')

    const row = screen.getByTestId('sync-remote')
    expect(row.getAttribute('data-checked')).toBe('false')
    expect(row.textContent).toContain('Ahead / behind: not checked')
    expect(row.textContent).not.toContain('In sync')
    expect(mockBdSyncCheckRemotes).not.toHaveBeenCalled()
  })

  it('does not check remotes when the beads queries are invalidated', async () => {
    mockBdSyncStatus.mockResolvedValue({ status: 'ok', data: status() })
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })

    rtlRender(
      <QueryClientProvider client={client}>
        <I18nextProvider i18n={i18n}>
          <SyncStatusView cwd="/repo" />
        </I18nextProvider>
      </QueryClientProvider>
    )

    await waitFor(() => {
      expect(screen.getByTestId('sync-summary')).toBeInTheDocument()
    })
    // What window focus, the watcher and a data reset do.
    await client.invalidateQueries({ queryKey: ['beads'] })
    await waitFor(() => {
      expect(mockBdSyncStatus).toHaveBeenCalledTimes(2)
    })
    await client.refetchQueries({ type: 'active' })
    expect(mockBdSyncCheckRemotes).not.toHaveBeenCalled()
  })

  it('"Check remotes" runs the remote check once and shows ahead / behind', async () => {
    mockBdSyncStatus.mockResolvedValue({
      status: 'ok',
      data: status({
        remotes: [remote('origin'), remote('peer'), remote('mirror')],
      }),
    })
    mockBdSyncCheckRemotes.mockResolvedValue({
      status: 'ok',
      data: [
        check({ name: 'origin' }),
        check({ name: 'peer', ahead: 3, behind: 1, hasConflicts: true }),
        check({
          name: 'mirror',
          ahead: null,
          behind: null,
          reachable: false,
          reachError: 'dial tcp: no such host',
        }),
      ],
    })

    render(<SyncStatusView cwd="/repo" />)

    fireEvent.click(await screen.findByTestId('sync-check-remotes'))

    await waitFor(() => {
      expect(
        screen
          .getAllByTestId('sync-remote')
          .every(r => r.getAttribute('data-checked') === 'true')
      ).toBe(true)
    })
    expect(mockBdSyncCheckRemotes).toHaveBeenCalledTimes(1)
    expect(mockBdSyncCheckRemotes).toHaveBeenCalledWith('/repo')

    const [origin, peer, mirror] = screen.getAllByTestId('sync-remote')
    expect(origin?.textContent).toContain('In sync')
    expect(peer?.textContent).toContain('3 commits ahead')
    expect(peer?.textContent).toContain('1 commit behind')
    expect(peer?.textContent).toContain('Conflicts')
    expect(peer?.textContent).not.toContain('In sync')
    expect(mirror?.textContent).toContain('Ahead: unknown')
    expect(mirror?.textContent).toContain('Behind: unknown')
    expect(mirror?.textContent).toContain('Unreachable')
    expect(mirror?.textContent).toContain('dial tcp: no such host')
    expect(screen.getByTestId('sync-check-hint').textContent).toMatch(
      /^Checked at /
    )
  })

  it('shows a failed remote check without retrying it', async () => {
    mockBdSyncStatus.mockResolvedValue({ status: 'ok', data: status() })
    mockBdSyncCheckRemotes.mockResolvedValue({
      status: 'error',
      error: { type: 'Timeout', seconds: 120 },
    })

    // The app's client retries failed queries once; the remote check
    // must opt out, so render with a client that would retry.
    const client = new QueryClient({
      defaultOptions: { queries: { retry: 1, retryDelay: 0 } },
    })
    rtlRender(
      <QueryClientProvider client={client}>
        <I18nextProvider i18n={i18n}>
          <SyncStatusView cwd="/repo" />
        </I18nextProvider>
      </QueryClientProvider>
    )

    fireEvent.click(await screen.findByTestId('sync-check-remotes'))

    const alert = await screen.findByTestId('sync-check-error')
    expect(alert.textContent).toContain('Could not check the remotes')
    expect(mockBdSyncCheckRemotes).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('sync-summary')).toBeInTheDocument()
  })

  it('says manual syncs are not counted when there was no auto-push', async () => {
    mockBdSyncStatus.mockResolvedValue({
      status: 'ok',
      data: status({ lastPush: null }),
    })

    render(<SyncStatusView cwd="/repo" />)

    await waitFor(() => {
      expect(screen.getByTestId('sync-last-push').textContent).toBe(
        'Never from this clone (manual syncs are not counted)'
      )
    })
    expect(screen.getByTestId('sync-pending').textContent).toBe('None')
  })

  it('renders the no-remote empty state without a check button', async () => {
    mockBdSyncStatus.mockResolvedValue({
      status: 'ok',
      data: status({ remotes: [] }),
    })

    render(<SyncStatusView cwd="/repo" />)

    await waitFor(() => {
      expect(screen.getByTestId('sync-no-remote')).toBeInTheDocument()
    })
    expect(screen.getByText('No Dolt remote')).toBeInTheDocument()
    // Commands render as <code>, not as literal markup.
    const command = screen.getByText('bd dolt remote add NAME URL')
    expect(command.tagName).toBe('CODE')
    expect(command.closest('p')).toHaveTextContent(
      'This database has no Dolt remote to sync with. Add one with bd dolt remote add NAME URL.'
    )
    expect(screen.queryByTestId('sync-run-sync')).not.toBeInTheDocument()
    expect(screen.queryByTestId('sync-check-remotes')).not.toBeInTheDocument()
  })

  it('renders the error state with the bd stderr', async () => {
    mockBdSyncStatus.mockResolvedValue({
      status: 'error',
      error: {
        type: 'NonZeroExit',
        code: 1,
        stdout: '',
        stderr: 'Error: no beads database found',
      },
    })

    render(<SyncStatusView cwd="/repo" />)

    const alert = await screen.findByTestId('sync-error', undefined, {
      timeout: 3000,
    })
    screen.getByTestId('sync-error-retry').click()
    expect(alert.textContent).toContain('Could not read the sync status')
    expect(alert.textContent).toContain('This folder has no Beads database yet')
  })

  it('shows skeleton rows while bd runs', () => {
    mockBdSyncStatus.mockReturnValue(new Promise(() => undefined))

    render(<SyncStatusView cwd="/repo" />)

    expect(screen.getAllByTestId('loading-row')).toHaveLength(3)
  })

  it('names the storage and the remote kind', async () => {
    mockBdSyncStatus.mockResolvedValue({ status: 'ok', data: status() })

    render(<SyncStatusView cwd="/repo" />)

    await waitFor(() => {
      expect(screen.getByTestId('sync-summary')).toBeInTheDocument()
    })
    expect(screen.getByTestId('sync-storage').textContent).toBe(
      'Storage: embedded Dolt in this clone'
    )
    expect(screen.queryByTestId('sync-live-hint')).toBeNull()
    expect(screen.getByTestId('sync-remote-kind').textContent).toBe(
      'Dolt server'
    )
    await waitFor(() => {
      expect(screen.getByTestId('sync-auto').textContent).toContain(
        'every 5 minutes'
      )
    })
  })

  it('shows a bd connect workspace as its server connection', async () => {
    mockBdSyncStatus.mockResolvedValue({
      status: 'ok',
      data: status({
        branch: '',
        commit: '',
        remotes: [],
        lastPush: null,
        storage: {
          mode: 'http',
          serverHost: null,
          serverPort: null,
          database: null,
          httpUrl: 'http://127.0.0.1:47990',
        },
      }),
    })
    render(<SyncStatusView cwd="/repo" />)
    await waitFor(() =>
      expect(screen.getByTestId('sync-storage').textContent).toBe(
        'Storage: bd server http://127.0.0.1:47990'
      )
    )
    expect(await screen.findByTestId('server-url')).toHaveTextContent(
      'http://127.0.0.1:47990'
    )
    expect(screen.queryByTestId('sync-summary')).not.toBeInTheDocument()
  })

  it('shows server storage with host, port and database', async () => {
    mockBdSyncStatus.mockResolvedValue({
      status: 'ok',
      data: status({
        storage: {
          mode: 'server',
          serverHost: 'db.example',
          serverPort: 3307,
          database: 'beads',
          httpUrl: null,
        },
      }),
    })

    render(<SyncStatusView cwd="/repo" />)

    await waitFor(() => {
      expect(screen.getByTestId('sync-storage').textContent).toBe(
        'Storage: Dolt server db.example:3307 · beads'
      )
    })
    expect(screen.getByTestId('sync-live-hint')).toBeInTheDocument()
  })

  it("Sync, Pull and Push run against the row's remote", async () => {
    mockBdSyncStatus.mockResolvedValue({ status: 'ok', data: status() })
    mockBdSyncRun.mockResolvedValue({
      status: 'ok',
      data: { outcome: 'ok', conflicts: [], message: 'ok' },
    })

    render(<SyncStatusView cwd="/repo" />)

    await waitFor(() => {
      expect(screen.getByTestId('sync-run-sync')).toBeInTheDocument()
    })
    fireEvent.click(screen.getByTestId('sync-run-sync'))
    await waitFor(() => {
      expect(screen.getByTestId('sync-last-run').dataset.outcome).toBe('ok')
    })
    expect(mockBdSyncRun).toHaveBeenCalledWith('/repo', 'sync', 'origin')

    fireEvent.click(screen.getByTestId('sync-run-pull'))
    await waitFor(() => {
      expect(mockBdSyncRun).toHaveBeenCalledWith('/repo', 'pull', 'origin')
    })
    await waitFor(() => {
      expect(screen.getByTestId('sync-run-push')).not.toBeDisabled()
    })
    fireEvent.click(screen.getByTestId('sync-run-push'))
    await waitFor(() => {
      expect(mockBdSyncRun).toHaveBeenCalledWith('/repo', 'push', 'origin')
    })
  })

  it('offers keep-local / take-remote after a conflict and syncs again', async () => {
    mockBdSyncStatus.mockResolvedValue({ status: 'ok', data: status() })
    mockBdSyncRun
      .mockResolvedValueOnce({
        status: 'ok',
        data: {
          outcome: 'conflict',
          conflicts: ['issues'],
          message: 'conflict',
        },
      })
      .mockResolvedValue({
        status: 'ok',
        data: { outcome: 'ok', conflicts: [], message: '' },
      })

    render(<SyncStatusView cwd="/repo" />)

    await waitFor(() => {
      expect(screen.getByTestId('sync-run-sync')).toBeInTheDocument()
    })
    fireEvent.click(screen.getByTestId('sync-run-sync'))
    await waitFor(() => {
      expect(screen.getByTestId('sync-keep-local')).toBeInTheDocument()
    })
    expect(screen.getByTestId('sync-last-run').dataset.outcome).toBe('conflict')

    fireEvent.click(screen.getByTestId('sync-take-remote'))
    await waitFor(() => {
      expect(mockBdSyncRun).toHaveBeenCalledTimes(3)
    })
    expect(mockBdSyncRun.mock.calls[1]).toEqual([
      '/repo',
      'pull_take_remote',
      'origin',
    ])
    expect(mockBdSyncRun.mock.calls[2]).toEqual(['/repo', 'sync', 'origin'])
    await waitFor(() => {
      expect(screen.getByTestId('sync-last-run').dataset.outcome).toBe('ok')
    })
  })

  it("shows a failed run with bd's message", async () => {
    mockBdSyncStatus.mockResolvedValue({ status: 'ok', data: status() })
    mockBdSyncRun.mockResolvedValue({
      status: 'error',
      error: {
        type: 'NonZeroExit',
        code: 1,
        stdout: '',
        stderr: 'fetch failed: no branches found',
      },
    })

    render(<SyncStatusView cwd="/repo" />)

    await waitFor(() => {
      expect(screen.getByTestId('sync-run-sync')).toBeInTheDocument()
    })
    fireEvent.click(screen.getByTestId('sync-run-sync'))
    await waitFor(() => {
      expect(screen.getByTestId('sync-last-run').dataset.outcome).toBe('error')
    })
    expect(screen.getByTestId('sync-last-run').textContent).toContain(
      'no branches found'
    )
    expect(screen.queryByTestId('sync-keep-local')).toBeNull()
  })

  it('offers settling a conflict on server storage too (Collier-tqb)', async () => {
    mockBdSyncStatus.mockResolvedValue({
      status: 'ok',
      data: status({
        storage: {
          mode: 'server',
          serverHost: '127.0.0.1',
          serverPort: 3307,
          database: 'beads',
          httpUrl: null,
        },
      }),
    })
    mockBdSyncRun
      .mockResolvedValueOnce({
        status: 'ok',
        data: { outcome: 'conflict', conflicts: ['issues'], message: '' },
      })
      .mockResolvedValue({
        status: 'ok',
        data: { outcome: 'ok', conflicts: [], message: '' },
      })

    render(<SyncStatusView cwd="/repo" />)

    fireEvent.click(await screen.findByTestId('sync-run-sync'))
    fireEvent.click(await screen.findByTestId('sync-keep-local'))

    await waitFor(() => {
      expect(mockBdSyncRun.mock.calls[1]).toEqual([
        '/repo',
        'pull_keep_local',
        'origin',
      ])
    })
  })

  it('shows a hint for a known failure (Collier-g3r)', async () => {
    mockBdSyncStatus.mockResolvedValue({ status: 'ok', data: status() })
    mockBdSyncRun.mockResolvedValue({
      status: 'error',
      error: {
        type: 'NonZeroExit',
        code: 1,
        stdout: '',
        stderr: 'git remote has no branches: cannot push',
      },
    })

    render(<SyncStatusView cwd="/repo" />)

    fireEvent.click(await screen.findByTestId('sync-run-sync'))

    const hint = await screen.findByTestId('sync-error-hint')
    expect(hint.textContent).toContain('first commit')
  })
})
