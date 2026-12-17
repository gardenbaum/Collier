import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { Issue } from '@/lib/bindings'
import { facetsOf } from '@/test/facets'
import { render as renderRaw } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import i18n from '@/i18n/config'
import { WorkspaceRail } from './WorkspaceRail'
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
  commands: {
    bdFacets: async (cwd: string) =>
      (await import('@/test/facets')).facetsVia(mockBdList, cwd),
    listWorkspaces: mockListWorkspaces,
    bdList: mockBdList,
  },
}))

vi.mock('@/lib/workspace-actions', () => ({
  WORKSPACE_LIST_KEY: ['workspace-list'],
  openWorkspace: mockOpenWorkspace,
}))

const issue = (status: string) =>
  ({ id: status, title: status, status }) as unknown as Issue

const entry = (path: string, source = 'recent', exists = true) => ({
  path,
  name: path.split('/').pop() ?? path,
  source,
  exists,
})

function renderRail(client = new QueryClient()) {
  return renderRaw(
    <QueryClientProvider client={client}>
      <I18nextProvider i18n={i18n}>
        <WorkspaceRail />
      </I18nextProvider>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mockOpenWorkspace.mockResolvedValue(undefined)
  mockBdList.mockResolvedValue({ status: 'ok', data: [] })
  mockListWorkspaces.mockResolvedValue({
    status: 'ok',
    data: [
      entry('/w/collier', 'current'),
      entry('/w/my-app'),
      entry('/w/gone', 'recent', false),
    ],
  })
  useWorkspaceStore.setState({ repoPath: '/w/collier', activeView: 'list' })
  useWorkspacePrefsStore.setState({ byPath: {}, order: [] })
})

describe('WorkspaceRail', () => {
  it('shows existing workspaces with initials, marks the active one', async () => {
    renderRail()
    const items = await screen.findAllByTestId('workspace-rail-item')
    expect(items.map(i => i.getAttribute('data-workspace-path'))).toEqual([
      '/w/collier',
      '/w/my-app',
    ])
    expect(items[0]).toHaveAttribute('data-active', 'true')
    expect(items[1]).toHaveTextContent('MA')
  })

  it('uses the custom emoji, name and order', async () => {
    useWorkspacePrefsStore.setState({
      byPath: { '/w/my-app': { name: 'App', emoji: '🚀' } },
      order: ['/w/my-app'],
    })
    renderRail()
    const items = await screen.findAllByTestId('workspace-rail-item')
    expect(items[0]).toHaveAttribute('data-workspace-path', '/w/my-app')
    expect(items[0]).toHaveTextContent('🚀')
    expect(items[0]).toHaveAttribute('aria-label', 'App')
  })

  it('switches on click and loads no other workspace for its badge', async () => {
    renderRail()
    const items = await screen.findAllByTestId('workspace-rail-item')
    fireEvent.click(items[1] as HTMLElement)
    expect(mockOpenWorkspace).toHaveBeenCalledWith('/w/my-app')
    expect(mockBdList).not.toHaveBeenCalledWith('/w/my-app', {})
  })

  it('shows the open-issue count from the cached Rust facets', async () => {
    const client = new QueryClient()
    client.setQueryData(
      ['beads', 'facets', '/w/my-app'],
      facetsOf([issue('open'), issue('blocked'), issue('closed')])
    )
    renderRail(client)
    await screen.findAllByTestId('workspace-rail-item')
    await waitFor(() => {
      expect(screen.getByTestId('workspace-rail-count')).toHaveTextContent('2')
    })
  })

  it('edits name and emoji from the context menu', async () => {
    renderRail()
    const items = await screen.findAllByTestId('workspace-rail-item')
    fireEvent.contextMenu(items[1] as HTMLElement)
    fireEvent.change(await screen.findByTestId('workspace-edit-name'), {
      target: { value: 'Mobile' },
    })
    fireEvent.change(screen.getByTestId('workspace-edit-emoji'), {
      target: { value: '📱' },
    })
    act(() => {
      fireEvent.click(screen.getByTestId('workspace-edit-save'))
    })
    expect(useWorkspacePrefsStore.getState().byPath['/w/my-app']).toEqual({
      name: 'Mobile',
      emoji: '📱',
    })
  })

  it('opens the projects overview', async () => {
    renderRail()
    fireEvent.click(await screen.findByTestId('workspace-rail-projects'))
    expect(useWorkspaceStore.getState().activeView).toBe('projects')
  })

  it('leaves «All projects» when a workspace is picked, also the active one', async () => {
    useWorkspaceStore.setState({ activeView: 'projects' })
    renderRail()
    const items = await screen.findAllByTestId('workspace-rail-item')
    fireEvent.click(items[0] as HTMLElement)
    expect(mockOpenWorkspace).not.toHaveBeenCalled()
    expect(useWorkspaceStore.getState().activeView).toBe('status')

    useWorkspaceStore.setState({ activeView: 'projects' })
    fireEvent.click(items[1] as HTMLElement)
    await waitFor(() => {
      expect(useWorkspaceStore.getState().activeView).toBe('status')
    })
  })

  it('keeps the current view when switching outside «All projects»', async () => {
    renderRail()
    const items = await screen.findAllByTestId('workspace-rail-item')
    fireEvent.click(items[1] as HTMLElement)
    await waitFor(() => expect(mockOpenWorkspace).toHaveBeenCalled())
    expect(useWorkspaceStore.getState().activeView).toBe('list')
  })

  it("holds no query observer on other workspaces' facets", async () => {
    const client = new QueryClient()
    client.setQueryData(['beads', 'facets', '/w/my-app'], facetsOf([]))
    renderRail(client)
    await screen.findAllByTestId('workspace-rail-item')
    const query = client
      .getQueryCache()
      .find({ queryKey: ['beads', 'facets', '/w/my-app'], exact: true })
    expect(query?.getObserversCount()).toBe(0)

    act(() => {
      client.setQueryData(
        ['beads', 'facets', '/w/my-app'],
        facetsOf([issue('open')])
      )
    })
    expect(screen.getByTestId('workspace-rail-count')).toHaveTextContent('1')
  })
})
