import { describe, it, expect, beforeEach, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from '@/test/test-utils'
import { axeViolations } from '@/test/axe'
import { ConnectToServer, ServerConnectionPanel } from './ServerConnection'

const cmd = vi.hoisted(() => ({
  bdConnection: vi.fn(),
  bdConnect: vi.fn(),
  bdDisconnect: vi.fn(),
  restartWatchRepo: vi.fn(),
}))
vi.mock('@/lib/tauri-bindings', () => ({ commands: cmd }))

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('sonner', () => ({ toast }))

const connected = {
  connected: true,
  url: 'http://127.0.0.1:47990',
  protocol: 'v0',
  projectId: '0e3a3119-b375',
  authActive: 'none',
  authRungs: [],
  reachable: true,
  error: null,
}

describe('ServerConnectionPanel', () => {
  beforeEach(() => {
    for (const f of Object.values(cmd)) f.mockReset()
    toast.success.mockReset()
    toast.error.mockReset()
    cmd.restartWatchRepo.mockResolvedValue({ status: 'ok', data: null })
  })

  it('shows the server, the credential and that it answers', async () => {
    cmd.bdConnection.mockResolvedValue({ status: 'ok', data: connected })
    render(<ServerConnectionPanel cwd="/w" />)
    expect(await screen.findByTestId('server-url')).toHaveTextContent(
      'http://127.0.0.1:47990'
    )
    expect(screen.getByTestId('server-project')).toHaveTextContent('0e3a3119')
    expect(screen.getByTestId('server-auth')).toHaveTextContent('None sent')
    expect(screen.getByTestId('server-connection-state')).toHaveAttribute(
      'data-reachable',
      'true'
    )
    expect(await axeViolations(document.body)).toEqual([])
  })

  it('says why the server does not answer', async () => {
    cmd.bdConnection.mockResolvedValue({
      status: 'ok',
      data: {
        ...connected,
        reachable: false,
        authActive: 'credentials_file',
        protocol: null,
        projectId: null,
        error:
          'cannot reach bd serve at http://127.0.0.1:47990: connection refused',
      },
    })
    render(<ServerConnectionPanel cwd="/w" />)
    expect(await screen.findByTestId('server-error')).toHaveTextContent(
      'The bd server at http://127.0.0.1:47990 does not answer'
    )
    expect(screen.getByTestId('server-unreachable-hint')).toBeInTheDocument()
    expect(screen.getByTestId('server-connection-state')).toHaveTextContent(
      'does not answer'
    )
    expect(screen.getByTestId('server-auth')).toHaveTextContent(
      'Credentials file'
    )
  })

  it('shows a failed lookup', async () => {
    cmd.bdConnection.mockResolvedValue({
      status: 'error',
      error: { type: 'Timeout', seconds: 5 },
    })
    render(<ServerConnectionPanel cwd="/w" />)
    expect(await screen.findByRole('alert')).toHaveTextContent('5')
  })

  it('disconnects and watches the folder again', async () => {
    const user = userEvent.setup()
    cmd.bdConnection.mockResolvedValue({ status: 'ok', data: connected })
    cmd.bdDisconnect
      .mockResolvedValueOnce({
        status: 'error',
        error: { type: 'NonZeroExit', code: 1, stderr: 'busy', stdout: '' },
      })
      .mockResolvedValueOnce({ status: 'ok', data: null })
    render(<ServerConnectionPanel cwd="/w" />)
    await user.click(await screen.findByTestId('server-disconnect'))
    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    expect(cmd.restartWatchRepo).not.toHaveBeenCalled()
    await user.click(screen.getByTestId('server-disconnect'))
    await waitFor(() => expect(cmd.restartWatchRepo).toHaveBeenCalledWith('/w'))
    expect(toast.success).toHaveBeenCalled()
  })
})

describe('ConnectToServer', () => {
  beforeEach(() => {
    for (const f of Object.values(cmd)) f.mockReset()
    cmd.restartWatchRepo.mockRejectedValue(new Error('no watcher'))
  })

  it('connects after bd checked the server, shows a refusal', async () => {
    const user = userEvent.setup()
    cmd.bdConnect
      .mockResolvedValueOnce({
        status: 'error',
        error: {
          type: 'NonZeroExit',
          code: 1,
          stdout: '',
          stderr: 'cannot reach bd serve at http://x',
        },
      })
      .mockResolvedValueOnce({
        status: 'ok',
        data: {
          url: 'http://127.0.0.1:47990',
          protocol: 'v0',
          projectId: 'p',
          issuePrefix: 'sv',
          serverVersion: '1.5.1',
        },
      })
    render(<ConnectToServer cwd="/w" />)
    await user.click(screen.getByTestId('server-connect-open'))
    const submit = screen.getByTestId('server-connect-submit')
    expect(submit).toBeDisabled()
    await user.type(
      screen.getByTestId('server-connect-url'),
      'http://127.0.0.1:47990'
    )
    await user.click(submit)
    expect(await screen.findByTestId('server-connect-error')).toHaveTextContent(
      'does not answer'
    )
    await user.click(screen.getByTestId('server-connect-submit'))
    await waitFor(() =>
      expect(cmd.bdConnect).toHaveBeenLastCalledWith(
        '/w',
        'http://127.0.0.1:47990'
      )
    )
    await waitFor(() => expect(cmd.restartWatchRepo).toHaveBeenCalled())
    expect(screen.queryByTestId('server-connect-form')).not.toBeInTheDocument()
  })

  it('closes the form on cancel', async () => {
    const user = userEvent.setup()
    render(<ConnectToServer cwd="/w" />)
    await user.click(screen.getByTestId('server-connect-open'))
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByTestId('server-connect-open')).toBeInTheDocument()
  })
})
