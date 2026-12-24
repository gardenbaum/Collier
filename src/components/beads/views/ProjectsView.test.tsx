import { describe, it, expect, beforeEach, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from '@/test/test-utils'
import { issueRow } from '@/test/issue-rows'
import { ProjectsView } from './ProjectsView'
import { useWorkspaceStore } from '@/store/workspace-store'
import { useWorkspacePrefsStore } from '@/store/workspace-prefs-store'

const { mockListWorkspaces, mockBdList, mockSummary, mockOpenWorkspace } =
  vi.hoisted(() => ({
    mockListWorkspaces: vi.fn(),
    mockBdList: vi.fn(),
    mockSummary: vi.fn(),
    mockOpenWorkspace: vi.fn(),
  }))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    bdFacets: async (cwd: string) =>
      (await import('@/test/facets')).facetsVia(mockBdList, cwd),
    listWorkspaces: mockListWorkspaces,
    bdList: mockBdList,
    bdWorkspaceSummary: mockSummary,
  },
}))

vi.mock('@/lib/workspace-actions', () => ({
  WORKSPACE_LIST_KEY: ['workspace-list'],
  openWorkspace: mockOpenWorkspace,
}))

function summary(open: number, inProgress: number, blocked: number) {
  return {
    open,
    inProgress,
    blocked,
    closed: 0,
    active: open + inProgress + blocked,
    total: open + inProgress + blocked,
    byStatus: [],
    source: 'count',
    takenAtMs: Date.UTC(2026, 11, 16, 12, 0),
  }
}

const paths = Array.from({ length: 10 }, (_, i) => `/w/${i}`)

beforeEach(() => {
  vi.clearAllMocks()
  mockOpenWorkspace.mockResolvedValue(undefined)
  useWorkspaceStore.setState({ repoPath: '/w/0', activeView: 'projects' })
  useWorkspacePrefsStore.setState({ byPath: {}, order: [] })
  mockListWorkspaces.mockResolvedValue({
    status: 'ok',
    data: paths.map((path, i) => ({
      path,
      name: String(i),
      source: i === 0 ? 'current' : 'recent',
      exists: true,
    })),
  })
  // The active workspace: its issue dataset.
  mockBdList.mockResolvedValue({
    status: 'ok',
    data: [
      issueRow({ id: 'a', status: 'open' }),
      issueRow({ id: 'b', status: 'blocked' }),
      issueRow({ id: 'c', status: 'closed' }),
    ],
  })
  mockSummary.mockImplementation((cwd: string) =>
    Promise.resolve(
      cwd === '/w/3'
        ? { status: 'error', error: { type: 'Timeout', seconds: 30 } }
        : cwd === '/w/4'
          ? { status: 'ok', data: summary(0, 0, 0) }
          : { status: 'ok', data: summary(1, 1, 2) }
    )
  )
})

describe('ProjectsView', () => {
  it('loads no issue list for inactive projects (D02)', async () => {
    render(<ProjectsView cwd="/w/0" />)
    const rows = await screen.findAllByTestId('projects-row')
    expect(rows).toHaveLength(10)
    await waitFor(() => {
      expect(mockSummary).toHaveBeenCalledTimes(9)
    })
    expect(mockBdList).toHaveBeenCalledTimes(1)
    expect(mockBdList).toHaveBeenCalledWith('/w/0', {})
    expect(mockSummary).not.toHaveBeenCalledWith('/w/0')
    await waitFor(() => {
      expect(rows[0]).toHaveTextContent(/1\s*0\s*1/)
    })
    expect(rows[1]).toHaveTextContent(/1\s*1\s*2/)
  })

  it('shows one failing project without holding up the others', async () => {
    render(<ProjectsView cwd="/w/0" />)
    const rows = await screen.findAllByTestId('projects-row')
    await waitFor(() => {
      expect(rows[3]).toHaveTextContent(/30/)
    })
    expect(rows[3]).toHaveTextContent('–')
    expect(rows[4]).toHaveTextContent(/0\s*0\s*0/)
    expect(rows[5]).toHaveTextContent(/1\s*1\s*2/)
  })

  it('takes new summaries on refresh', async () => {
    render(<ProjectsView cwd="/w/0" />)
    await waitFor(() => {
      expect(mockSummary).toHaveBeenCalledTimes(9)
    })
    fireEvent.click(screen.getByTestId('projects-refresh'))
    await waitFor(() => {
      expect(mockSummary).toHaveBeenCalledTimes(18)
    })
  })

  it('opens another project and shows its list', async () => {
    render(<ProjectsView cwd="/w/0" />)
    const [first] = await screen.findAllByTestId('projects-open')
    if (first === undefined) throw new Error('no open button')
    fireEvent.click(first)
    expect(mockOpenWorkspace).toHaveBeenCalledWith('/w/1')
    await waitFor(() => {
      expect(useWorkspaceStore.getState().activeView).toBe('list')
    })
  })
})
