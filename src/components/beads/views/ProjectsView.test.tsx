import { describe, it, expect, beforeEach, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from '@/test/test-utils'
import { ProjectsView } from './ProjectsView'
import { useWorkspaceStore } from '@/store/workspace-store'
import { useWorkspacePrefsStore } from '@/store/workspace-prefs-store'

const { mockListWorkspaces, mockBdList, mockOpenWorkspace } = vi.hoisted(
  () => ({
    mockListWorkspaces: vi.fn(),
    mockBdList: vi.fn(),
    mockOpenWorkspace: vi.fn(),
  })
)

vi.mock('@/lib/tauri-bindings', () => ({
  commands: { listWorkspaces: mockListWorkspaces, bdList: mockBdList },
}))

vi.mock('@/lib/workspace-actions', () => ({
  WORKSPACE_LIST_KEY: ['workspace-list'],
  openWorkspace: mockOpenWorkspace,
}))

beforeEach(() => {
  vi.clearAllMocks()
  mockOpenWorkspace.mockResolvedValue(undefined)
  useWorkspaceStore.setState({ repoPath: '/w/a', activeView: 'projects' })
  useWorkspacePrefsStore.setState({ byPath: {}, order: [] })
  mockListWorkspaces.mockResolvedValue({
    status: 'ok',
    data: [
      { path: '/w/a', name: 'a', source: 'current', exists: true },
      { path: '/w/b', name: 'b', source: 'recent', exists: true },
    ],
  })
  mockBdList.mockImplementation((cwd: string) =>
    Promise.resolve(
      cwd === '/w/b'
        ? {
            status: 'ok',
            data: [
              { status: 'open' },
              { status: 'in_progress' },
              { status: 'blocked' },
              { status: 'blocked' },
            ],
          }
        : { status: 'error', error: { type: 'BdNotInPath' } }
    )
  )
})

describe('ProjectsView', () => {
  it('lists every workspace with its counts', async () => {
    render(<ProjectsView cwd="/w/a" />)
    const rows = await screen.findAllByTestId('projects-row')
    expect(rows).toHaveLength(2)
    await waitFor(() => {
      expect(rows[1]).toHaveTextContent(/1\s*1\s*2/)
    })
    expect(mockBdList).toHaveBeenCalledWith('/w/b', {})
  })

  it('opens another project and shows its list', async () => {
    render(<ProjectsView cwd="/w/a" />)
    fireEvent.click(await screen.findByTestId('projects-open'))
    expect(mockOpenWorkspace).toHaveBeenCalledWith('/w/b')
    await waitFor(() => {
      expect(useWorkspaceStore.getState().activeView).toBe('list')
    })
  })
})
