import { describe, it, expect, beforeEach, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from '@/test/test-utils'
import { McpServerSettings } from './McpServerSettings'

const { cmd, mockToast } = vi.hoisted(() => ({
  cmd: {
    loadPreferences: vi.fn(),
    savePreferences: vi.fn(),
    mcpServerStatus: vi.fn(),
    mcpServerStart: vi.fn(),
    mcpServerStop: vi.fn(),
  },
  mockToast: { success: vi.fn(), error: vi.fn() },
}))
vi.mock('@/lib/tauri-bindings', () => ({ commands: cmd }))
vi.mock('sonner', () => ({ toast: mockToast }))

const off = { running: false, port: null, url: null, token: null }
const on = {
  running: true,
  port: 47931,
  url: 'http://127.0.0.1:47931/mcp',
  token: 'a'.repeat(64),
}

describe('McpServerSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    cmd.loadPreferences.mockResolvedValue({
      status: 'ok',
      data: { theme: 'system', recent_repos: [] },
    })
    cmd.savePreferences.mockResolvedValue({ status: 'ok', data: null })
    cmd.mcpServerStatus.mockResolvedValue(off)
  })

  it('starts the server, keeps its token and shows the connect line', async () => {
    const user = userEvent.setup()
    cmd.mcpServerStart.mockResolvedValue({ status: 'ok', data: on })
    render(<McpServerSettings />)
    const toggle = await screen.findByTestId('mcp-server-toggle')
    await waitFor(() => expect(toggle).toBeEnabled())
    cmd.mcpServerStatus.mockResolvedValue(on)
    await user.click(toggle)
    await waitFor(() =>
      expect(cmd.mcpServerStart).toHaveBeenCalledWith(47931, null)
    )
    await waitFor(() =>
      expect(cmd.savePreferences).toHaveBeenCalledWith(
        expect.objectContaining({
          mcp_server: { enabled: true, port: 47931, token: on.token },
        })
      )
    )
    expect(await screen.findByTestId('mcp-server-info')).toHaveTextContent(
      `claude mcp add --transport http collier ${on.url} --header "Authorization: Bearer ${on.token}"`
    )
    expect(screen.getByTestId('mcp-server-port')).toBeDisabled()
  })

  it('keeps no token when the server reports none', async () => {
    const user = userEvent.setup()
    cmd.mcpServerStart.mockResolvedValue({
      status: 'ok',
      data: { ...on, token: null },
    })
    render(<McpServerSettings />)
    const toggle = await screen.findByTestId('mcp-server-toggle')
    await waitFor(() => expect(toggle).toBeEnabled())
    await user.click(toggle)
    await waitFor(() =>
      expect(cmd.savePreferences).toHaveBeenCalledWith(
        expect.objectContaining({
          mcp_server: { enabled: true, port: 47931, token: null },
        })
      )
    )
    expect(screen.queryByTestId('mcp-server-info')).not.toBeInTheDocument()
  })

  it('copies the command and the token', async () => {
    const user = userEvent.setup()
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })
    cmd.mcpServerStatus.mockResolvedValue(on)
    render(<McpServerSettings />)
    await user.click(await screen.findByTestId('mcp-copy-token'))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(on.token))
    await user.click(screen.getByTestId('mcp-copy-command'))
    await waitFor(() =>
      expect(writeText).toHaveBeenLastCalledWith(
        expect.stringContaining('claude mcp add')
      )
    )
    expect(mockToast.success).toHaveBeenCalledWith('Copied')
  })

  it('stops a running server', async () => {
    const user = userEvent.setup()
    cmd.mcpServerStatus.mockResolvedValue(on)
    cmd.mcpServerStop.mockResolvedValue(off)
    cmd.loadPreferences.mockResolvedValue({
      status: 'ok',
      data: {
        theme: 'system',
        recent_repos: [],
        mcp_server: { enabled: true, port: 47931, token: on.token },
      },
    })
    render(<McpServerSettings />)
    const toggle = await screen.findByTestId('mcp-server-toggle')
    await waitFor(() => expect(toggle).toBeChecked())
    await user.click(toggle)
    await waitFor(() => expect(cmd.mcpServerStop).toHaveBeenCalled())
    await waitFor(() =>
      expect(cmd.savePreferences).toHaveBeenCalledWith(
        expect.objectContaining({
          mcp_server: { enabled: false, port: 47931, token: on.token },
        })
      )
    )
  })

  it('refuses a bad port and reports a failed start', async () => {
    const user = userEvent.setup()
    cmd.mcpServerStart.mockResolvedValue({
      status: 'error',
      error: { type: 'IoError', message: 'address in use' },
    })
    render(<McpServerSettings />)
    const port = await screen.findByTestId('mcp-server-port')
    await user.clear(port)
    await user.type(port, '80')
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(screen.getByTestId('mcp-server-toggle')).toBeDisabled()
    await user.clear(port)
    await user.type(port, '5000')
    const toggle = screen.getByTestId('mcp-server-toggle')
    await waitFor(() => expect(toggle).toBeEnabled())
    await user.click(toggle)
    await waitFor(() => expect(mockToast.error).toHaveBeenCalled())
    expect(cmd.mcpServerStart).toHaveBeenCalledWith(5000, null)
  })
})
