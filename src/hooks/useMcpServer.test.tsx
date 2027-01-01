import { describe, it, expect, beforeEach, vi } from 'vitest'
import { waitFor } from '@testing-library/react'
import { render } from '@/test/test-utils'
import { useWorkspaceStore } from '@/store/workspace-store'
import { useMcpContext, useMcpServerStartup } from './useMcpServer'

const { cmd, mockLogger } = vi.hoisted(() => ({
  cmd: {
    loadPreferences: vi.fn(),
    mcpServerStart: vi.fn(),
    mcpServerStatus: vi.fn(),
    mcpSetContext: vi.fn(),
  },
  mockLogger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock('@/lib/tauri-bindings', () => ({ commands: cmd }))
vi.mock('@/lib/logger', () => ({ logger: mockLogger }))

function Startup() {
  useMcpServerStartup()
  return null
}
function Context() {
  useMcpContext()
  return null
}

const prefs = (mcp_server: unknown) => ({
  status: 'ok',
  data: { theme: 'system', recent_repos: [], mcp_server },
})

describe('useMcpServer', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    cmd.mcpSetContext.mockResolvedValue(null)
  })

  it('starts the server at launch when it was on, once', async () => {
    cmd.loadPreferences.mockResolvedValue(
      prefs({ enabled: true, port: 47000, token: 't'.repeat(64) })
    )
    cmd.mcpServerStart.mockResolvedValue({
      status: 'error',
      error: { type: 'IoError', message: 'in use' },
    })
    const { rerender } = render(<Startup />)
    await waitFor(() =>
      expect(cmd.mcpServerStart).toHaveBeenCalledWith(47000, 't'.repeat(64))
    )
    rerender(<Startup />)
    await waitFor(() => expect(mockLogger.warn).toHaveBeenCalled())
    expect(cmd.mcpServerStart).toHaveBeenCalledTimes(1)
  })

  it('starts quietly when the port is free', async () => {
    cmd.loadPreferences.mockResolvedValue(
      prefs({ enabled: true, port: 47001, token: null })
    )
    cmd.mcpServerStart.mockResolvedValue({
      status: 'ok',
      data: { running: true, port: 47001, url: 'u', token: 'x' },
    })
    render(<Startup />)
    await waitFor(() =>
      expect(cmd.mcpServerStart).toHaveBeenCalledWith(47001, null)
    )
    expect(mockLogger.warn).not.toHaveBeenCalled()
  })

  it('leaves it off otherwise', async () => {
    cmd.loadPreferences.mockResolvedValue(prefs(null))
    render(<Startup />)
    await waitFor(() => expect(cmd.loadPreferences).toHaveBeenCalled())
    expect(cmd.mcpServerStart).not.toHaveBeenCalled()
  })

  it('does not start again when the server is turned on later', async () => {
    cmd.loadPreferences.mockResolvedValueOnce(prefs(null))
    const { rerender } = render(<Startup />)
    await waitFor(() => expect(cmd.loadPreferences).toHaveBeenCalled())
    cmd.loadPreferences.mockResolvedValue(
      prefs({ enabled: true, port: 47002, token: null })
    )
    rerender(<Startup />)
    expect(cmd.mcpServerStart).not.toHaveBeenCalled()
  })

  it('reports a closed workspace as none', async () => {
    useWorkspaceStore.setState({ repoPath: '/ws', activeView: 'list' })
    render(<Context />)
    useWorkspaceStore.setState({ repoPath: null, selectedIssueId: null })
    await waitFor(() =>
      expect(cmd.mcpSetContext).toHaveBeenLastCalledWith(
        expect.objectContaining({ workspace: null })
      )
    )
  })

  it('reports what the person has open', async () => {
    useWorkspaceStore.setState({
      repoPath: '/ws',
      activeView: 'list',
      selectedIssueId: 'ws-1',
    })
    render(<Context />)
    await waitFor(() =>
      expect(cmd.mcpSetContext).toHaveBeenCalledWith({
        workspace: '/ws',
        view: 'list',
        selectedIssue: 'ws-1',
      })
    )
  })
})
