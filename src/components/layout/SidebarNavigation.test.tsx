import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, fireEvent, screen } from '@testing-library/react'
import { render } from '@/test/test-utils'
import { SidebarNavigation } from './SidebarNavigation'
import { useUIStore } from '@/store/ui-store'
import { useWorkspaceStore } from '@/store/workspace-store'
import { useIssueFilterStore } from '@/store/issue-filter-store'
import { useIssueSortStore } from '@/store/issue-sort-store'
import { useSavedViewsStore } from '@/store/saved-views-store'
import { useIssueTableStore } from '@/store/issue-table-store'
import { useFavoritesStore } from '@/store/favorites-store'
import {
  resetWorkspaceRowsForTests,
  rowsMark,
  seedRows,
} from '@/lib/workspace-rows'
import { axeViolations } from '@/test/axe'

const { mockBdList, mockBdGateList } = vi.hoisted(() => ({
  mockBdList: vi.fn(),
  mockBdGateList: vi.fn(),
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: { bdList: mockBdList, bdGateList: mockBdGateList },
}))

const REPO = '/repo/a'

beforeEach(() => {
  mockBdList.mockResolvedValue({ status: 'ok', data: [] })
  mockBdGateList.mockResolvedValue({ status: 'ok', data: [] })
  useWorkspaceStore.setState({ repoPath: REPO, activeView: 'list' })
  useIssueFilterStore.getState().clearAll()
  useIssueSortStore.setState({ sort: null })
  useSavedViewsStore.setState({ byRepo: {} })
  useIssueTableStore.getState().reset()
})

describe('SidebarNavigation — saved views', () => {
  it('offers saving only while the list has a filter or a sort', async () => {
    render(<SidebarNavigation />)
    expect(screen.queryByTestId('sidebar-saved-view-save')).toBeNull()

    act(() => useIssueFilterStore.getState().toggleStatus('open'))
    expect(screen.getByTestId('sidebar-saved-view-save')).toBeInTheDocument()

    act(() => useWorkspaceStore.getState().setActiveView('graph'))
    expect(screen.queryByTestId('sidebar-saved-view-save')).toBeNull()
    // Tempo-02 package 5: no axe violations in this state.
    expect(await axeViolations(document.body)).toEqual([])
  })

  it('saves the current filter and sort under a name, per workspace', () => {
    act(() => {
      useIssueFilterStore.getState().toggleStatus('open')
      useIssueFilterStore.getState().toggleLabel('ui')
      useIssueSortStore.getState().toggleSort('priority')
    })
    render(<SidebarNavigation />)

    fireEvent.click(screen.getByTestId('sidebar-saved-view-save'))
    const input = screen.getByTestId('sidebar-saved-view-name')
    fireEvent.change(input, { target: { value: 'Mine' } })
    fireEvent.submit(input)

    const views = useSavedViewsStore.getState().byRepo[REPO] ?? []
    expect(views).toHaveLength(1)
    expect(views[0]?.name).toBe('Mine')
    expect(views[0]?.filter.status).toEqual(['open'])
    expect(views[0]?.filter.labels).toEqual(['ui'])
    expect(views[0]?.sort).toEqual({ key: 'priority', direction: 'asc' })
    expect(screen.getByTestId('sidebar-saved-view-Mine')).toBeInTheDocument()
    expect(useSavedViewsStore.getState().byRepo['/repo/b']).toBeUndefined()
  })

  it('applying a view restores filter and sort and shows the list', () => {
    useSavedViewsStore.getState().saveView(
      REPO,
      'Bugs',
      {
        status: [],
        priority: [0],
        type: ['bug'],
        labels: [],
        assignees: [],
      },
      { key: 'id', direction: 'desc' }
    )
    useWorkspaceStore.setState({ activeView: 'ready' })
    render(<SidebarNavigation />)

    fireEvent.click(screen.getByTestId('sidebar-saved-view-Bugs'))

    expect(useWorkspaceStore.getState().activeView).toBe('list')
    expect(useIssueFilterStore.getState().type).toEqual(['bug'])
    expect(useIssueFilterStore.getState().priority).toEqual([0])
    expect(useIssueSortStore.getState().sort).toEqual({
      key: 'id',
      direction: 'desc',
    })
  })

  it('saves and restores the table layout with a view', () => {
    act(() => useIssueTableStore.getState().setGroupBy('epic'))
    render(<SidebarNavigation />)
    fireEvent.click(screen.getByTestId('sidebar-saved-view-save'))
    const input = screen.getByTestId('sidebar-saved-view-name')
    fireEvent.change(input, { target: { value: 'By epic' } })
    fireEvent.submit(input)
    const [view] = useSavedViewsStore.getState().byRepo[REPO] ?? []
    expect(view?.table?.groupBy).toBe('epic')

    act(() => useIssueTableStore.getState().reset())
    fireEvent.click(screen.getByTestId('sidebar-saved-view-By epic'))
    expect(useIssueTableStore.getState().table.groupBy).toBe('epic')
  })

  it('replaces a view with the same name and deletes a view', () => {
    const store = useSavedViewsStore.getState()
    const empty = {
      status: [],
      priority: [],
      type: [],
      labels: [],
      assignees: [],
    }
    store.saveView(REPO, 'X', empty, null)
    store.saveView(REPO, 'X', { ...empty, labels: ['a'] }, null)
    expect(useSavedViewsStore.getState().byRepo[REPO]).toHaveLength(1)
    render(<SidebarNavigation />)

    fireEvent.click(screen.getByTestId('sidebar-saved-view-X-delete'))
    expect(useSavedViewsStore.getState().byRepo[REPO]).toEqual([])
    expect(screen.queryByTestId('sidebar-saved-view-X')).toBeNull()
  })

  it('keeps the delete button in the tab order for keyboard users', () => {
    useSavedViewsStore
      .getState()
      .saveView(
        REPO,
        'K',
        { status: [], priority: [], type: [], labels: [], assignees: [] },
        null
      )
    render(<SidebarNavigation />)
    const del = screen.getByTestId('sidebar-saved-view-K-delete')
    // Hidden by opacity, not display:none, so Tab still reaches it.
    expect(del.className).not.toMatch(/(^|\s)hidden(\s|$)/)
    del.focus()
    expect(document.activeElement).toBe(del)
  })

  it('Escape closes the name form without saving', () => {
    act(() => useIssueFilterStore.getState().toggleStatus('open'))
    render(<SidebarNavigation />)
    fireEvent.click(screen.getByTestId('sidebar-saved-view-save'))
    const input = screen.getByTestId('sidebar-saved-view-name')
    fireEvent.change(input, { target: { value: 'Draft' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByTestId('sidebar-saved-view-name')).toBeNull()
    expect(useSavedViewsStore.getState().byRepo[REPO]).toBeUndefined()
  })
})

describe('SidebarNavigation — «Braucht dich» counter', () => {
  it('shows how many items need the user', async () => {
    mockBdGateList.mockResolvedValue({
      status: 'ok',
      data: [
        {
          issue: {
            id: 'g-1',
            title: 'Review',
            status: 'open',
            priority: 1,
            issue_type: 'gate',
            created_at: '2026-01-01T00:00:00Z',
          },
          isClosed: false,
        },
      ],
    })
    render(<SidebarNavigation />)
    expect(
      await screen.findByTestId('sidebar-attention-count')
    ).toHaveTextContent('1')
  })

  it('hides the counter when nothing needs the user', async () => {
    render(<SidebarNavigation />)
    await screen.findByTestId('sidebar-view-attention')
    expect(screen.queryByTestId('sidebar-attention-count')).toBeNull()
  })
})

describe('SidebarNavigation — areas (Work-01 C)', () => {
  it('moves between areas with the arrow keys, Home and End', () => {
    render(<SidebarNavigation />)
    const work = screen.getByTestId('sidebar-area-work')
    expect(work).toHaveAttribute('tabindex', '0')
    expect(screen.getByTestId('sidebar-area-plan')).toHaveAttribute(
      'tabindex',
      '-1'
    )

    fireEvent.keyDown(work, { key: 'ArrowRight' })
    expect(useWorkspaceStore.getState().activeView).toBe('status')
    expect(document.activeElement).toBe(screen.getByTestId('sidebar-area-plan'))

    fireEvent.keyDown(screen.getByTestId('sidebar-area-plan'), { key: 'End' })
    expect(useWorkspaceStore.getState().activeView).toBe('raw')
    fireEvent.keyDown(screen.getByTestId('sidebar-area-tools'), {
      key: 'ArrowDown',
    })
    expect(useWorkspaceStore.getState().activeView).toBe('attention')
    fireEvent.keyDown(screen.getByTestId('sidebar-area-work'), {
      key: 'ArrowLeft',
    })
    expect(useWorkspaceStore.getState().activeView).toBe('raw')
    fireEvent.keyDown(screen.getByTestId('sidebar-area-tools'), {
      key: 'ArrowUp',
    })
    expect(screen.getByTestId('sidebar-area-repository')).toHaveAttribute(
      'aria-selected',
      'true'
    )
    fireEvent.keyDown(screen.getByTestId('sidebar-area-repository'), {
      key: 'Home',
    })
    expect(screen.getByTestId('sidebar-area-work')).toHaveAttribute(
      'aria-selected',
      'true'
    )
    fireEvent.keyDown(screen.getByTestId('sidebar-area-work'), { key: 'a' })
    expect(screen.getByTestId('sidebar-area-work')).toHaveAttribute(
      'aria-selected',
      'true'
    )
  })

  it('offers the diagnostics window in the Tools area', () => {
    useWorkspaceStore.setState({ activeView: 'raw' })
    render(<SidebarNavigation />)
    fireEvent.click(screen.getByTestId('sidebar-open-diagnostics'))
    expect(useUIStore.getState().diagnosticsOpen).toBe(true)
    useUIStore.getState().setDiagnosticsOpen(false)
  })

  it('shows «All projects» with the Work area', () => {
    useWorkspaceStore.setState({ activeView: 'projects' })
    render(<SidebarNavigation />)
    expect(screen.getByTestId('sidebar-area-work')).toHaveAttribute(
      'aria-selected',
      'true'
    )
  })
})

describe('SidebarNavigation — saved views by keyboard (Work-01)', () => {
  const filter = {
    status: ['open'],
    priority: [],
    type: [],
    labels: [],
    assignees: [],
  }

  beforeEach(() => {
    const store = useSavedViewsStore.getState()
    store.saveView(REPO, 'One', filter, null)
    store.saveView(REPO, 'Two', filter, null)
  })

  const names = () =>
    (useSavedViewsStore.getState().byRepo[REPO] ?? []).map(v => v.name)

  it('renames with F2 (Enter saves, Escape cancels) and the pencil', () => {
    render(<SidebarNavigation />)
    fireEvent.keyDown(screen.getByTestId('sidebar-saved-view-One'), {
      key: 'F2',
    })
    let input = screen.getByTestId('sidebar-saved-view-rename-input')
    fireEvent.change(input, { target: { value: 'Uno' } })
    fireEvent.submit(input)
    expect(names()).toEqual(['Uno', 'Two'])

    fireEvent.click(screen.getByTestId('sidebar-saved-view-Two-rename'))
    input = screen.getByTestId('sidebar-saved-view-rename-input')
    fireEvent.change(input, { target: { value: 'Dos' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    fireEvent.blur(input)
    expect(names()).toEqual(['Uno', 'Two'])
    expect(screen.queryByTestId('sidebar-saved-view-rename-input')).toBeNull()

    // Leaving the field keeps what was typed.
    fireEvent.keyDown(screen.getByTestId('sidebar-saved-view-Two'), {
      key: 'F2',
    })
    input = screen.getByTestId('sidebar-saved-view-rename-input')
    fireEvent.change(input, { target: { value: 'Zwei' } })
    fireEvent.blur(input)
    expect(names()).toEqual(['Uno', 'Zwei'])
  })

  it('moves with Alt+arrows and deletes with Delete', () => {
    render(<SidebarNavigation />)
    const two = screen.getByTestId('sidebar-saved-view-Two')
    expect(two).toHaveAttribute('aria-keyshortcuts', 'Alt+2')
    fireEvent.keyDown(two, { key: 'ArrowUp', altKey: true })
    expect(names()).toEqual(['Two', 'One'])
    fireEvent.keyDown(screen.getByTestId('sidebar-saved-view-Two'), {
      key: 'ArrowDown',
      altKey: true,
    })
    expect(names()).toEqual(['One', 'Two'])
    // Other keys leave the views alone.
    fireEvent.keyDown(screen.getByTestId('sidebar-saved-view-One'), {
      key: 'x',
    })
    expect(names()).toEqual(['One', 'Two'])
    fireEvent.keyDown(screen.getByTestId('sidebar-saved-view-One'), {
      key: 'Delete',
    })
    expect(names()).toEqual(['Two'])
  })

  it('gives only the first nine views a shortcut; a blank rename is ignored', () => {
    const store = useSavedViewsStore.getState()
    for (let i = 3; i <= 10; i++) store.saveView(REPO, `V${i}`, filter, null)
    render(<SidebarNavigation />)
    expect(screen.getByTestId('sidebar-saved-view-V9')).toHaveAttribute(
      'aria-keyshortcuts',
      'Alt+9'
    )
    expect(screen.getByTestId('sidebar-saved-view-V10')).not.toHaveAttribute(
      'aria-keyshortcuts'
    )
    fireEvent.keyDown(screen.getByTestId('sidebar-saved-view-One'), {
      key: 'F2',
    })
    const input = screen.getByTestId('sidebar-saved-view-rename-input')
    fireEvent.keyDown(input, { key: 'a' })
    fireEvent.change(input, { target: { value: '   ' } })
    fireEvent.submit(input)
    expect(names()[0]).toBe('One')
  })
})

describe('SidebarNavigation — favourites (Work-01)', () => {
  beforeEach(() => {
    useFavoritesStore.setState({ byRepo: {} })
    resetWorkspaceRowsForTests()
  })

  it('lists starred issues with their titles and opens one', () => {
    seedRows(
      REPO,
      [{ id: 'f-1', title: 'Starred one' } as never],
      rowsMark(REPO)
    )
    useFavoritesStore.getState().toggle(REPO, 'f-1')
    useFavoritesStore.getState().toggle(REPO, 'f-2')
    useWorkspaceStore.setState({ activeView: 'ready' })
    render(<SidebarNavigation />)
    expect(screen.getByTestId('sidebar-favorite-f-1')).toHaveTextContent(
      'Starred one'
    )
    // Not loaded (or gone): the id stands in for the title.
    expect(screen.getByTestId('sidebar-favorite-f-2')).toHaveTextContent('f-2')
    fireEvent.click(screen.getByTestId('sidebar-favorite-f-1'))
    expect(useWorkspaceStore.getState().selectedIssueId).toBe('f-1')
    expect(useWorkspaceStore.getState().activeView).toBe('ready')
  })

  it('opens a favourite from «All projects» in the list', () => {
    useFavoritesStore.getState().toggle(REPO, 'f-3')
    useWorkspaceStore.setState({ activeView: 'projects' })
    render(<SidebarNavigation />)
    fireEvent.click(screen.getByTestId('sidebar-favorite-f-3'))
    expect(useWorkspaceStore.getState().activeView).toBe('list')
    expect(useWorkspaceStore.getState().selectedIssueId).toBe('f-3')
  })

  it('shows nothing without favourites', () => {
    render(<SidebarNavigation />)
    expect(screen.queryByTestId('sidebar-favorites')).toBeNull()
  })
})
