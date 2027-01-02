/**
 * Tests for the BdNotInPath bootstrap modal.
 *
 * Contract: when `commands.checkBdVersionCmd()` returns
 * `Result.error` of variant `BdNotInPath`, the modal renders blocking
 * the app. It offers two actions:
 *   - "Recheck" — re-invokes the command (in case the user installed `bd` mid-session)
 *   - "Quit"    — closes the Tauri window
 *
 * The install command itself is exposed via a copy button.
 */
import { describe, it, expect, beforeEach, vi, type Mock } from 'vitest'
import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from '@/test/test-utils'
import { useWorkspaceStore } from '@/store/workspace-store'
import type { BdDiagnosis } from '@/lib/tauri-bindings'

// React 19 + Vitest: silence "act() not configured" warnings.
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

// Hoisted mocks — must be declared before the import of the SUT.
const {
  mockCheckBdVersionCmd,
  mockDiagnoseBdCmd,
  mockWriteText,
  mockClose,
  mockLoggerWarn,
  mockLoggerError,
  mockMutateAsync,
} = vi.hoisted(() => ({
  mockCheckBdVersionCmd: vi.fn(),
  mockDiagnoseBdCmd: vi.fn(),
  mockWriteText: vi.fn(),
  mockClose: vi.fn(),
  mockLoggerWarn: vi.fn(),
  mockLoggerError: vi.fn(),
  mockMutateAsync: vi.fn(),
}))

const preferencesFixture = {
  theme: 'system',
  quick_pane_shortcut: null,
  language: null,
  recent_repos: ['/repo'],
  bd_path: null,
}

vi.mock('@/services/preferences', () => ({
  usePreferences: () => ({ data: preferencesFixture }),
  useSavePreferences: () => ({
    mutateAsync: mockMutateAsync,
    isPending: false,
  }),
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    checkBdVersionCmd: mockCheckBdVersionCmd,
    diagnoseBdCmd: mockDiagnoseBdCmd,
  },
}))

vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({
  writeText: mockWriteText,
}))

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    close: mockClose,
  }),
}))

// Logger noise reduction — warn/error captured for assertion.
vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: mockLoggerWarn,
    error: mockLoggerError,
  },
}))

// Lazy import so the mocks above are wired before the SUT is evaluated.
const importSut = () => import('./BdNotInPath')

const nothingFound: BdDiagnosis = {
  found: null,
  problems: [],
  searched: [{ source: 'login_shell', detail: '/bin/zsh' }],
  platform: 'macos',
}

beforeEach(() => {
  vi.clearAllMocks()
  useWorkspaceStore.setState({ repoPath: null })
  mockDiagnoseBdCmd.mockResolvedValue(nothingFound)
  mockWriteText.mockResolvedValue(undefined)
  mockClose.mockResolvedValue(undefined)
  mockMutateAsync.mockResolvedValue(undefined)
})

describe('BdNotInPath modal', () => {
  it('renders when bd is not in PATH', async () => {
    mockCheckBdVersionCmd.mockResolvedValue({
      status: 'error',
      error: { type: 'BdNotInPath' },
    })

    const { BdNotInPath } = await importSut()
    render(<BdNotInPath />)

    await waitFor(() => {
      expect(mockCheckBdVersionCmd).toHaveBeenCalledTimes(1)
    })

    // Title and body
    expect(await screen.findByText('bd not found')).toBeInTheDocument()
    expect(screen.getByText('brew install beads')).toBeInTheDocument()
    expect(screen.getByText('Login shell: /bin/zsh')).toBeInTheDocument()

    // Action buttons
    expect(screen.getByRole('button', { name: /recheck/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /quit/i })).toBeInTheDocument()
  })

  it('does not render the blocking modal when bd is found', async () => {
    mockCheckBdVersionCmd.mockResolvedValue({
      status: 'ok',
      data: '1.0.5',
    })

    const { BdNotInPath } = await importSut()
    render(<BdNotInPath />)

    await waitFor(() => {
      expect(mockCheckBdVersionCmd).toHaveBeenCalledTimes(1)
    })

    // The blocking content is absent when bd is present
    expect(screen.queryByText('bd not found')).not.toBeInTheDocument()
  })

  it('recheck button re-invokes the check', async () => {
    // First call: not in path. Second call: still not in path (so the modal stays).
    mockCheckBdVersionCmd.mockResolvedValue({
      status: 'error',
      error: { type: 'BdNotInPath' },
    })

    const { BdNotInPath } = await importSut()
    const user = userEvent.setup()
    render(<BdNotInPath />)

    const recheck = await screen.findByRole('button', { name: /recheck/i })
    expect(mockCheckBdVersionCmd).toHaveBeenCalledTimes(1)

    await user.click(recheck)

    await waitFor(() => {
      expect(mockCheckBdVersionCmd).toHaveBeenCalledTimes(2)
    })
  })

  it('quit button closes the current window', async () => {
    mockCheckBdVersionCmd.mockResolvedValue({
      status: 'error',
      error: { type: 'BdNotInPath' },
    })

    const { BdNotInPath } = await importSut()
    const user = userEvent.setup()
    render(<BdNotInPath />)

    const quit = await screen.findByRole('button', { name: /quit/i })

    await user.click(quit)

    await waitFor(() => {
      expect(mockClose).toHaveBeenCalledTimes(1)
    })
  })

  it('copy button writes the install command to the clipboard', async () => {
    mockCheckBdVersionCmd.mockResolvedValue({
      status: 'error',
      error: { type: 'BdNotInPath' },
    })

    const { BdNotInPath } = await importSut()
    const user = userEvent.setup()
    render(<BdNotInPath />)

    // Use findBy to wait for the post-mount render.
    const copy = await screen.findByRole('button', {
      name: 'Copy command: brew install beads',
    })

    await user.click(copy)

    await waitFor(() => {
      expect(mockWriteText).toHaveBeenCalledTimes(1)
    })

    // The argument is the install command itself (no markdown backticks).
    const callArg = (mockWriteText as Mock).mock.calls[0]?.[0]
    expect(callArg).toBe('brew install beads')
  })

  it('hides the modal after a successful recheck', async () => {
    // First call: not in path. Second call: ok.
    mockCheckBdVersionCmd
      .mockResolvedValueOnce({
        status: 'error',
        error: { type: 'BdNotInPath' },
      })
      .mockResolvedValueOnce({ status: 'ok', data: '1.0.5' })

    const { BdNotInPath } = await importSut()
    const user = userEvent.setup()
    render(<BdNotInPath />)

    const recheck = await screen.findByRole('button', { name: /recheck/i })

    await user.click(recheck)

    await waitFor(() => {
      expect(screen.queryByText('bd not found')).not.toBeInTheDocument()
    })

    expect(mockCheckBdVersionCmd).toHaveBeenCalledTimes(2)
  })

  describe('bd path entry', () => {
    const notInPath = {
      status: 'error',
      error: { type: 'BdNotInPath' },
    } as const

    async function submitPath(path: string) {
      const { BdNotInPath } = await importSut()
      const user = userEvent.setup()
      render(<BdNotInPath />)
      const input = await screen.findByLabelText(
        'Already installed? Path to the bd executable:'
      )
      await user.type(input, path)
      await user.click(screen.getByRole('button', { name: 'Use path' }))
    }

    it('saves the path as bd_path, keeps other prefs and hides the modal once bd starts', async () => {
      mockCheckBdVersionCmd
        .mockResolvedValueOnce(notInPath)
        .mockResolvedValueOnce({ status: 'ok', data: '1.3.4' })

      await submitPath(' /opt/tools/bd ')

      await waitFor(() => {
        expect(screen.queryByText('bd not found')).not.toBeInTheDocument()
      })
      expect(mockMutateAsync).toHaveBeenCalledWith({
        ...preferencesFixture,
        bd_path: '/opt/tools/bd',
      })
      expect(mockCheckBdVersionCmd).toHaveBeenCalledTimes(2)
    })

    it('shows an inline error when bd is still missing after saving the path', async () => {
      mockCheckBdVersionCmd.mockResolvedValue(notInPath)

      await submitPath('/wrong/bd')

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'bd could not be started from /wrong/bd'
      )
      expect(await screen.findByText('bd not found')).toBeInTheDocument()
    })

    it('does not recheck when saving the path fails', async () => {
      mockCheckBdVersionCmd.mockResolvedValue(notInPath)
      mockMutateAsync.mockRejectedValue(new Error('disk full'))

      await submitPath('/opt/tools/bd')

      await waitFor(() => {
        expect(mockLoggerError).toHaveBeenCalledWith(
          'Failed to save bd path',
          expect.anything()
        )
      })
      expect(mockCheckBdVersionCmd).toHaveBeenCalledTimes(1)
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })
  })

  it('unexpected error variant still shows the modal and logs a warn (covers L34-L35)', async () => {
    // `commands.checkBdVersionCmd` can return errors other than
    // BdNotInPath (e.g. a runner panic, a transport timeout that
    // reaches the typed-error layer). interpretCheckResult treats
    // those as "missing" so the modal still blocks the user, but
    // logs the unexpected shape via logger.warn so it's visible in
    // dev diagnostics.
    mockCheckBdVersionCmd.mockResolvedValue({
      status: 'error',
      error: { type: 'RunnerError', message: 'bd segfault' },
    })

    const { BdNotInPath } = await importSut()
    render(<BdNotInPath />)

    await waitFor(() => {
      expect(mockCheckBdVersionCmd).toHaveBeenCalledTimes(1)
    })

    // Modal renders (state falls through to 'missing' via the
    // catch-all branch in interpretCheckResult).
    expect(await screen.findByText('bd not found')).toBeInTheDocument()

    // logger.warn was called with a diagnostic that mentions the
    // unexpected error.
    expect(mockLoggerWarn).toHaveBeenCalledWith(
      'bd check returned unexpected error',
      expect.objectContaining({
        error: expect.objectContaining({ type: 'RunnerError' }),
      })
    )
  })

  it('recheck swallows a thrown probe and keeps the modal (covers L70-L71)', async () => {
    // First probe: not in path (modal opens). Recheck invocation:
    // the command rejects (not a structured error — it throws).
    // handleRecheck's catch must mark the issue as still missing
    // and log via logger.error. The modal stays open because we
    // can't prove bd is installed.
    mockCheckBdVersionCmd
      .mockResolvedValueOnce({
        status: 'error',
        error: { type: 'BdNotInPath' },
      })
      .mockRejectedValueOnce(new Error('IPC channel closed'))

    const { BdNotInPath } = await importSut()
    const user = userEvent.setup()
    render(<BdNotInPath />)

    const recheck = await screen.findByRole('button', { name: /recheck/i })

    await user.click(recheck)

    // Modal stays open — a thrown probe is treated as "missing".
    await waitFor(() => {
      expect(screen.getByText('bd not found')).toBeInTheDocument()
    })

    expect(mockCheckBdVersionCmd).toHaveBeenCalledTimes(2)
    expect(mockLoggerError).toHaveBeenCalledWith(
      'bd check threw',
      expect.objectContaining({ err: expect.any(Error) })
    )
  })

  it('copy button logs but stays silent when writeText rejects (covers L81)', async () => {
    // writeText can throw (clipboard permission denied, Tauri
    // clipboard manager missing, …). handleCopy's catch swallows
    // the error and logs it; the user-observable result is just
    // that the modal stays put and no further action is taken.
    mockCheckBdVersionCmd.mockResolvedValue({
      status: 'error',
      error: { type: 'BdNotInPath' },
    })
    mockWriteText.mockRejectedValueOnce(new Error('clipboard unavailable'))

    const { BdNotInPath } = await importSut()
    const user = userEvent.setup()
    render(<BdNotInPath />)

    const copy = await screen.findByRole('button', {
      name: 'Copy command: brew install beads',
    })

    await user.click(copy)

    // The error is captured by logger.error — there's no toast or
    // thrown error, the failure is silent on purpose (UX: never
    // pop an alert over the install instructions).
    await waitFor(() => {
      expect(mockLoggerError).toHaveBeenCalledWith(
        'Failed to copy command',
        expect.objectContaining({ err: expect.any(Error) })
      )
    })

    // Modal still renders — the copy failure is non-blocking.
    expect(await screen.findByText('bd not found')).toBeInTheDocument()
  })

  it('initial probe rejection shows the modal with logger.error (covers L55-L57)', async () => {
    // Different from the unmount-race test: here the component
    // stays mounted through the rejection, so the .catch body's
    // logger.error + setState('missing') actually run. This is
    // the catch-all when `commands.checkBdVersionCmd` itself
    // throws (e.g. the Tauri IPC channel dropped mid-handshake).
    mockCheckBdVersionCmd.mockRejectedValueOnce(new Error('IPC channel closed'))

    const { BdNotInPath } = await importSut()
    render(<BdNotInPath />)

    await waitFor(() => {
      expect(mockCheckBdVersionCmd).toHaveBeenCalledTimes(1)
    })

    // Modal renders — a thrown probe is treated as "missing".
    expect(await screen.findByText('bd not found')).toBeInTheDocument()

    expect(mockLoggerError).toHaveBeenCalledWith(
      'bd check threw',
      expect.objectContaining({ err: expect.any(Error) })
    )
  })

  it('unmount before settle: cancelled guards short-circuit both .then and .catch (covers L51, L55-L57)', async () => {
    // Same unmount-race pattern as VersionCheck.test.tsx: render,
    // unmount, then resolve/reject the in-flight probe. The
    // `if (cancelled) return` guards inside the .then and .catch
    // blocks must short-circuit so the unmounted component never
    // calls setState (React would warn about the update).
    //
    // First: reject after unmount — exercises the .catch guard
    // (L55-L57: cancelled check + logger.error + setState are all
    // skipped).
    let rejectProbe!: (reason: unknown) => void
    mockCheckBdVersionCmd.mockImplementationOnce(
      () =>
        new Promise((_res, rej) => {
          rejectProbe = rej
        })
    )

    const { BdNotInPath } = await importSut()
    const { unmount: unmountReject } = render(<BdNotInPath />)
    unmountReject()
    rejectProbe(new Error('late failure after unmount'))

    // Drain microtasks so the rejected promise's .catch handler runs.
    await new Promise(resolve => setTimeout(resolve, 0))

    // Neither logger.error nor the modal-render path fired because
    // cancelled was true. logger.error would have been called if
    // the catch body had executed (the `setState('missing')` on
    // an unmounted component is what we actually want to prevent).
    expect(mockLoggerError).not.toHaveBeenCalled()

    // Second: resolve after unmount — exercises the .then guard
    // (L51: cancelled check skipped so interpretCheckResult +
    // setState never run).
    let resolveProbe!: (value: unknown) => void
    mockCheckBdVersionCmd.mockImplementationOnce(
      () =>
        new Promise(res => {
          resolveProbe = res
        })
    )

    const { unmount: unmountResolve } = render(<BdNotInPath />)
    unmountResolve()
    resolveProbe({ status: 'error', error: { type: 'BdNotInPath' } })

    await new Promise(resolve => setTimeout(resolve, 0))

    // If the .then body had executed, logger.warn would NOT be
    // called here (BdNotInPath goes through the early return).
    // We assert the negative invariant: no error log for the
    // unmount-then-resolve case either.
    expect(mockLoggerError).not.toHaveBeenCalled()
    expect(mockLoggerWarn).not.toHaveBeenCalled()
  })
})

describe('bd from a project', () => {
  const missing = { status: 'error', error: { type: 'BdNotInPath' } }

  it('lets the start screen go on and checks the chosen project itself', async () => {
    mockCheckBdVersionCmd.mockImplementation((cwd: string | null) =>
      Promise.resolve(
        cwd === '/code/app' ? { status: 'ok', data: '1.5.1' } : missing
      )
    )
    const user = userEvent.setup()
    const { BdNotInPath } = await importSut()
    render(<BdNotInPath />)
    expect(await screen.findByText('bd not found')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Choose project' }))
    expect(screen.queryByText('bd not found')).not.toBeInTheDocument()

    act(() => useWorkspaceStore.setState({ repoPath: '/code/app' }))
    await waitFor(() => {
      expect(mockCheckBdVersionCmd).toHaveBeenLastCalledWith('/code/app')
    })
    expect(mockDiagnoseBdCmd).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('bd not found')).not.toBeInTheDocument()
  })

  it('explains each problem of the project with its command', async () => {
    useWorkspaceStore.setState({ repoPath: '/code/app' })
    mockCheckBdVersionCmd.mockResolvedValue(missing)
    mockDiagnoseBdCmd.mockResolvedValue({
      ...nothingFound,
      problems: [
        {
          kind: 'mise_tool_not_installed',
          config: '/code/app/mise.toml',
          tool: 'github:gastownhall/beads@1.5.1',
        },
      ],
    })
    const user = userEvent.setup()
    const { BdNotInPath } = await importSut()
    render(<BdNotInPath />)

    expect(
      await screen.findByText(
        'github:gastownhall/beads@1.5.1 is listed in /code/app/mise.toml, but this version is not installed yet.'
      )
    ).toBeInTheDocument()
    expect(screen.getByText("mise -C '/code/app' install")).toBeInTheDocument()

    await user.click(
      screen.getByRole('button', { name: 'Open another project' })
    )
    expect(useWorkspaceStore.getState().repoPath).toBeNull()
    await waitFor(() => {
      expect(screen.queryByText('bd not found')).not.toBeInTheDocument()
    })
  })

  it('says that a bd was found but does not start', async () => {
    mockCheckBdVersionCmd.mockResolvedValue({
      status: 'error',
      error: { type: 'IoError', message: 'Permission denied' },
    })
    mockDiagnoseBdCmd.mockResolvedValue({
      ...nothingFound,
      found: { path: '/opt/bd', source: 'path', version: null },
      problems: [{ kind: 'not_executable', path: '/opt/bd' }],
    })
    const { BdNotInPath } = await importSut()
    render(<BdNotInPath />)
    expect(await screen.findByText('bd does not start')).toBeInTheDocument()
    expect(screen.getByText("chmod +x '/opt/bd'")).toBeInTheDocument()
  })

  it('does not ask to install bd when only the project folder is gone', async () => {
    useWorkspaceStore.setState({ repoPath: '/gone' })
    mockCheckBdVersionCmd.mockResolvedValue({
      status: 'error',
      error: { type: 'NotARepo', path: '/gone' },
    })
    mockDiagnoseBdCmd.mockResolvedValue({
      ...nothingFound,
      found: { path: '/opt/bd', source: 'path', version: '1.5.1' },
      problems: [{ kind: 'project_missing', path: '/gone' }],
    })
    const { BdNotInPath } = await importSut()
    render(<BdNotInPath />)
    expect(
      await screen.findByText('Project folder not found')
    ).toBeInTheDocument()
    expect(screen.queryByTestId('bd-install')).not.toBeInTheDocument()
  })

  it('closes when bd was installed between check and diagnosis', async () => {
    mockCheckBdVersionCmd.mockResolvedValue(missing)
    mockDiagnoseBdCmd.mockResolvedValue({
      ...nothingFound,
      found: { path: '/opt/bd', source: 'path', version: '1.5.1' },
    })
    const { BdNotInPath } = await importSut()
    render(<BdNotInPath />)
    await waitFor(() => expect(mockDiagnoseBdCmd).toHaveBeenCalled())
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('still offers the install commands when the diagnosis fails', async () => {
    mockCheckBdVersionCmd.mockResolvedValue(missing)
    mockDiagnoseBdCmd.mockRejectedValue(new Error('ipc'))
    const { BdNotInPath } = await importSut()
    render(<BdNotInPath />)
    expect(await screen.findByText('brew install beads')).toBeInTheDocument()
    expect(screen.queryByTestId('bd-searched')).not.toBeInTheDocument()
  })
})
