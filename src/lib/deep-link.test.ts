import { describe, it, expect, vi, beforeEach } from 'vitest'
import { issueLink, openDeepLinkTarget } from './deep-link'
import { useWorkspaceStore } from '@/store/workspace-store'

const { mockList, mockOpenWorkspace, mockToast, mockLogger } = vi.hoisted(
  () => ({
    mockList: vi.fn(),
    mockOpenWorkspace: vi.fn(),
    mockToast: { error: vi.fn(), success: vi.fn() },
    mockLogger: {
      warn: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
      debug: vi.fn(),
    },
  })
)

vi.mock('@/lib/tauri-bindings', () => ({
  commands: { listWorkspaces: mockList },
}))
vi.mock('@/lib/workspace-actions', () => ({
  openWorkspace: (path: string) => {
    useWorkspaceStore.getState().switchWorkspace(path)
    return (
      (mockOpenWorkspace(path) as Promise<void> | undefined) ??
      Promise.resolve()
    )
  },
}))
vi.mock('sonner', () => ({ toast: mockToast }))
vi.mock('@/lib/logger', () => ({ logger: mockLogger }))

const known = (...paths: string[]) => ({
  status: 'ok',
  data: paths.map(path => ({ path, name: path, source: 'recent' })),
})

describe('issueLink', () => {
  it('encodes the id and the workspace path', () => {
    expect(issueLink('x-1', '/home/f/my repo')).toBe(
      'collier://issue/x-1?repo=%2Fhome%2Ff%2Fmy%20repo'
    )
  })
})

describe('openDeepLinkTarget', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useWorkspaceStore.setState({ repoPath: '/a', selectedIssueId: null })
  })

  it('opens an issue of the active workspace', async () => {
    await expect(
      openDeepLinkTarget({ issue_id: 'a-1', repo: null })
    ).resolves.toBe(true)
    expect(useWorkspaceStore.getState().selectedIssueId).toBe('a-1')
    await openDeepLinkTarget({ issue_id: 'a-2', repo: '/a' })
    expect(useWorkspaceStore.getState().selectedIssueId).toBe('a-2')
    expect(mockList).not.toHaveBeenCalled()
  })

  it('waits for a workspace when the link names none', async () => {
    useWorkspaceStore.setState({ repoPath: null })
    await expect(openDeepLinkTarget({ issue_id: 'a-1' })).resolves.toBe(false)
    expect(useWorkspaceStore.getState().selectedIssueId).toBeNull()
  })

  it('switches to a known workspace, then opens the issue', async () => {
    mockList.mockResolvedValue(known('/a', '/b'))
    await openDeepLinkTarget({ issue_id: 'b-1', repo: '/b' })
    expect(mockOpenWorkspace).toHaveBeenCalledWith('/b')
    expect(useWorkspaceStore.getState().repoPath).toBe('/b')
    expect(useWorkspaceStore.getState().selectedIssueId).toBe('b-1')
  })

  it('refuses a workspace the user does not know', async () => {
    mockList.mockResolvedValue(known('/a'))
    await openDeepLinkTarget({ issue_id: 'x-1', repo: '/tmp/evil' })
    expect(mockOpenWorkspace).not.toHaveBeenCalled()
    expect(useWorkspaceStore.getState().repoPath).toBe('/a')
    expect(mockToast.error).toHaveBeenCalledWith(
      expect.stringContaining('/tmp/evil')
    )
  })

  it('refuses the workspace when the list cannot be read', async () => {
    mockList.mockResolvedValue({ status: 'error', error: 'io' })
    await openDeepLinkTarget({ issue_id: 'b-1', repo: '/b' })
    expect(mockOpenWorkspace).not.toHaveBeenCalled()
    expect(mockLogger.warn).toHaveBeenCalled()
  })

  it('does not select the issue when the user switched away meanwhile', async () => {
    mockList.mockResolvedValue(known('/a', '/b', '/c'))
    mockOpenWorkspace.mockImplementationOnce(async () => {
      useWorkspaceStore.getState().switchWorkspace('/c')
    })
    await openDeepLinkTarget({ issue_id: 'b-1', repo: '/b' })
    expect(useWorkspaceStore.getState().repoPath).toBe('/c')
    expect(useWorkspaceStore.getState().selectedIssueId).toBeNull()
  })

  it('lets a newer link win over a slower earlier one', async () => {
    mockList.mockResolvedValue(known('/a', '/b'))
    let release!: () => void
    mockOpenWorkspace.mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          release = resolve
        })
    )
    const slow = openDeepLinkTarget({ issue_id: 'b-2', repo: '/b' })
    await vi.waitFor(() => expect(mockOpenWorkspace).toHaveBeenCalled())
    await openDeepLinkTarget({ issue_id: 'b-3', repo: '/b' })
    release()
    await slow
    expect(useWorkspaceStore.getState().selectedIssueId).toBe('b-3')
  })
})
