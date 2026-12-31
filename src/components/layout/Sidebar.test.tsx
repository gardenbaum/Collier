/**
 * Tests for the Sidebar — workspace views and the label/assignee
 * filter lists. The status/priority/type chips moved to the filter
 * panel above the list (see IssueFilterPanel.test.tsx).
 *
 * Spec R2 (M1 issue-core): wire the FilterSidebar + Labels panel
 * to actually filter the list by status, priority, type, assignee,
 * and label. Multiple filters combine with AND; show active
 * filters; provide clear-all.
 *
 * ponytail: every filter toggle writes to `useIssueFilterStore`
 * and the IssueListView consumes the same store. Sidebar tests
 * focus on the Sidebar's contract (toggle wiring, active state,
 * Clear-all visibility); the "filters flow through to bdList" half
 * is covered by IssueListView.test.tsx.
 */
import { render, screen, act } from '@/test/test-utils'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { Sidebar } from './Sidebar'
import { useIssueFilterStore } from '@/store/issue-filter-store'
import { useWorkspaceStore } from '@/store/workspace-store'
import type { AssigneeWithCount, LabelWithCount } from '@/lib/bindings'
import { issuesFromFacetMocks } from '@/test/facet-fixtures'

// ponytail: hoisted so the vi.mock factory can reference the mock fns.
// The Sidebar fires `bdLabelListAll`, `bdAssigneeListAll`, and
// `bdStatuses` against `repoPath` from `useWorkspaceStore`. Empty
// repoPath disables all three queries (see the `enabled:
// repoPath !== null` flag) so tests that only exercise the view list
// / filter chip sections don't have to mock the queries at all. The
// status catalog drives the status filter chips — when unstested, the
// hook falls back to the v1 built-in status names so the existing
// test suite covers the built-in label path. Tests that want to
// exercise a custom status (the `statusLabelFor` fallback branch in
// Sidebar.tsx line 74) override `mockBdStatuses` with `mockResolvedValueOnce`.
//
// The label and assignee facets are counted from the workspace's
// issue dataset (`bdList`). The two facet mocks below describe the
// rows a test wants; `mockBdList` turns them into matching issues
// (or returns the first error), so each test still states its
// fixture as facet rows.
const {
  mockBdLabelListAll,
  mockBdAssigneeListAll,
  mockBdStatuses,
  mockBdList,
} = vi.hoisted(() => ({
  mockBdLabelListAll: vi.fn(),
  mockBdAssigneeListAll: vi.fn(),
  mockBdStatuses: vi.fn(),
  mockBdList: vi.fn(),
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    bdFacets: async (cwd: string) =>
      (await import('@/test/facets')).facetsVia(mockBdList, cwd),
    bdList: mockBdList,
    bdGateList: () => Promise.resolve({ status: 'ok', data: [] }),
    bdStatuses: mockBdStatuses,
  },
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

beforeEach(() => {
  vi.clearAllMocks()
  useWorkspaceStore.setState({ activeView: 'list' })
  mockBdList.mockImplementation(() =>
    issuesFromFacetMocks(mockBdLabelListAll, mockBdAssigneeListAll)
  )
  // ponytail: each test starts from a clean filter state. The store
  // has `persist` middleware so a previous test's localStorage entry
  // could leak into the next test via rehydration; clear both.
  useIssueFilterStore.getState().clearAll()
  useIssueFilterStore.persist.clearStorage()
  useIssueFilterStore.setState({
    status: [],
    priority: [],
    type: [],
    labels: [],
    assignees: [],
  })
  // Default repo path: a known fixture root. Tests that need no
  // repo can override this with `setRepoPath(null)`.
  useWorkspaceStore.setState({ repoPath: '/fake/repo' })
})

const SAMPLE_LABELS: LabelWithCount[] = [
  { label: 'auth', count: 3 },
  { label: 'bug', count: 5 },
  { label: 'frontend', count: 2 },
]

const SAMPLE_ASSIGNEES: AssigneeWithCount[] = [
  { assignee: 'alice', count: 4 },
  { assignee: 'bob', count: 2 },
  { assignee: 'carol', count: 1 },
]

describe('Sidebar — views', () => {
  it('shows the five areas and only the Work views in the Work area', () => {
    useWorkspaceStore.setState({ activeView: 'list' })
    render(<Sidebar />)
    for (const area of ['work', 'plan', 'agents', 'repository', 'tools']) {
      expect(screen.getByTestId(`sidebar-area-${area}`)).toBeInTheDocument()
    }
    expect(screen.getByTestId('sidebar-area-work')).toHaveAttribute(
      'aria-selected',
      'true'
    )
    for (const view of ['attention', 'list', 'ready', 'blocked', 'search']) {
      expect(screen.getByTestId(`sidebar-view-${view}`)).toBeInTheDocument()
    }
    for (const view of ['status', 'epic', 'graph', 'sync', 'raw', 'agents']) {
      expect(screen.queryByTestId(`sidebar-view-${view}`)).toBeNull()
    }
  })

  it('shows no filter chips: they live in the panel above the list', () => {
    useWorkspaceStore.setState({ activeView: 'list' })
    const { unmount } = render(<Sidebar />)
    expect(screen.queryByText(/^Filters$/i)).toBeNull()
    expect(screen.queryByTestId('sidebar-filter-status-chip-open')).toBeNull()
    unmount()
    useWorkspaceStore.setState({ activeView: 'graph' })
    render(<Sidebar />)
    expect(screen.getByTestId('sidebar-view-graph')).toBeInTheDocument()
    expect(screen.getByTestId('sidebar-area-plan')).toHaveAttribute(
      'aria-selected',
      'true'
    )
  })

  it('highlights the active view', () => {
    useWorkspaceStore.setState({ activeView: 'list' })
    render(<Sidebar />)
    expect(
      screen.getByTestId('sidebar-view-list').getAttribute('data-active')
    ).toBe('true')
  })

  it('clicking an area opens it, clicking a view switches the view', () => {
    useWorkspaceStore.setState({ activeView: 'list' })
    render(<Sidebar />)

    act(() => {
      screen.getByTestId('sidebar-area-plan').click()
    })
    expect(useWorkspaceStore.getState().activeView).toBe('status')

    act(() => {
      screen.getByTestId('sidebar-view-graph').click()
    })
    expect(useWorkspaceStore.getState().activeView).toBe('graph')
    expect(
      screen.getByTestId('sidebar-view-graph').getAttribute('data-active')
    ).toBe('true')
    expect(
      screen.getByTestId('sidebar-view-status').getAttribute('data-active')
    ).toBe('false')
  })
})

describe('Sidebar — section labels', () => {
  it('renders the LABELS section label', () => {
    render(<Sidebar />)
    expect(screen.getByText(/^Labels$/i)).toBeInTheDocument()
  })

  it('renders the ASSIGNEES section label', () => {
    render(<Sidebar />)
    expect(screen.getByText(/^Assignees$/i)).toBeInTheDocument()
  })
})

describe('Sidebar — labels section', () => {
  beforeEach(() => {
    mockBdLabelListAll.mockResolvedValue({ status: 'ok', data: SAMPLE_LABELS })
  })

  it('renders one button per label from the issue dataset', async () => {
    render(<Sidebar />)
    // Wait for the query to resolve and React to commit the rows.
    for (const label of SAMPLE_LABELS) {
      expect(
        await screen.findByTestId(`sidebar-label-${label.label}`)
      ).toBeInTheDocument()
    }
  })

  it('clicking a label button toggles the label filter', async () => {
    render(<Sidebar />)
    const bugButton = await screen.findByTestId('sidebar-label-bug')
    expect(bugButton.getAttribute('data-active')).toBe('false')

    act(() => {
      bugButton.click()
    })
    expect(useIssueFilterStore.getState().labels).toEqual(['bug'])
    expect(
      screen.getByTestId('sidebar-label-bug').getAttribute('data-active')
    ).toBe('true')

    // Toggle off.
    act(() => {
      screen.getByTestId('sidebar-label-bug').click()
    })
    expect(useIssueFilterStore.getState().labels).toEqual([])
  })

  it('shows the error placeholder and renders no label rows when the issue dataset fails', async () => {
    // ponytail: cover the `throw r.error` branch in
    // `bdLabelListAll` queryFn (Sidebar.tsx line 153). When the
    // Rust side returns `{status:'error', error: ...}` the
    // queryFn throws, react-query transitions to error state
    // (test client has `retry: false`), and the Sidebar swaps the
    // labels list for `sidebar-labels-error` and renders nothing
    // else — no per-label buttons.
    mockBdLabelListAll.mockResolvedValue({
      status: 'error',
      error: { type: 'IoError', message: 'label boom' },
    })
    render(<Sidebar />)

    expect(
      await screen.findByTestId('sidebar-labels-error')
    ).toBeInTheDocument()
    // No per-label buttons should render in the error state.
    // The placeholder testid `sidebar-labels-error` does NOT
    // match `/^sidebar-label-/` (it has the plural `-labels-`),
    // so this regex only catches real label rows.
    expect(screen.queryAllByTestId(/^sidebar-label-/)).toHaveLength(0)
    // Loading placeholder never appears once the error fires.
    expect(
      screen.queryByTestId('sidebar-labels-loading')
    ).not.toBeInTheDocument()
    expect(screen.queryByTestId('sidebar-labels-empty')).not.toBeInTheDocument()
  })

  it('renders the empty placeholder when no issue has a label', async () => {
    // ponytail: cover the `sortedLabels.length === 0` branch in
    // Sidebar.tsx line 393. When a workspace has zero labels the
    // Sidebar shows the same `—` placeholder used for the error
    // state, but the data-testid is `sidebar-labels-empty` (not
    // `-error`) so QA selectors can tell the two states apart. The
    // empty-state testid is the only place `length === 0` is
    // exercised — the populated case is covered by every other
    // labels-section test.
    mockBdLabelListAll.mockResolvedValue({ status: 'ok', data: [] })
    render(<Sidebar />)

    expect(
      await screen.findByTestId('sidebar-labels-empty')
    ).toBeInTheDocument()
    // No per-label buttons in the empty state.
    expect(screen.queryAllByTestId(/^sidebar-label-/)).toHaveLength(0)
    // The error testid never appears alongside the empty testid —
    // the two branches are mutually exclusive.
    expect(screen.queryByTestId('sidebar-labels-error')).not.toBeInTheDocument()
  })
})

describe('Sidebar — assignees section', () => {
  beforeEach(() => {
    mockBdAssigneeListAll.mockResolvedValue({
      status: 'ok',
      data: SAMPLE_ASSIGNEES,
    })
  })

  it('renders one button per assignee from the issue dataset', async () => {
    render(<Sidebar />)
    for (const a of SAMPLE_ASSIGNEES) {
      expect(
        await screen.findByTestId(`sidebar-filter-assignee-${a.assignee}`)
      ).toBeInTheDocument()
    }
  })

  it('groups agent identities under their person with a total', async () => {
    mockBdAssigneeListAll.mockResolvedValue({
      status: 'ok',
      data: [
        { assignee: 'Claude', count: 1 },
        { assignee: 'Claude/a1', count: 2 },
        { assignee: 'Claude/b2', count: 3 },
        { assignee: 'bob', count: 2 },
      ],
    })
    render(<Sidebar />)
    const group = await screen.findByTestId(
      'sidebar-assignee-group-filter-Claude'
    )
    expect(group).toHaveTextContent('6')
    // Identities stay folded until asked for.
    expect(screen.queryByTestId('sidebar-filter-assignee-Claude/a1')).toBeNull()
    expect(
      screen.getByTestId('sidebar-filter-assignee-bob')
    ).toBeInTheDocument()

    act(() => {
      group.click()
    })
    expect(useIssueFilterStore.getState().assignees.sort()).toEqual([
      'Claude',
      'Claude/a1',
      'Claude/b2',
    ])
    expect(group).toHaveAttribute('aria-pressed', 'true')

    act(() => {
      screen.getByTestId('sidebar-assignee-group-toggle-Claude').click()
    })
    const one = screen.getByTestId('sidebar-filter-assignee-Claude/b2')
    act(() => {
      one.click()
    })
    expect(useIssueFilterStore.getState().assignees).not.toContain('Claude/b2')
    expect(
      screen.getByTestId('sidebar-assignee-group-filter-Claude')
    ).toHaveAttribute('aria-pressed', 'false')

    // A partly active group turns all identities on.
    act(() => {
      screen.getByTestId('sidebar-assignee-group-filter-Claude').click()
    })
    expect(useIssueFilterStore.getState().assignees.sort()).toEqual([
      'Claude',
      'Claude/a1',
      'Claude/b2',
    ])
  })

  it('clicking an assignee button toggles the assignee filter', async () => {
    render(<Sidebar />)
    const aliceButton = await screen.findByTestId(
      'sidebar-filter-assignee-alice'
    )
    expect(aliceButton.getAttribute('data-active')).toBe('false')

    act(() => {
      aliceButton.click()
    })
    expect(useIssueFilterStore.getState().assignees).toEqual(['alice'])
    expect(
      screen
        .getByTestId('sidebar-filter-assignee-alice')
        .getAttribute('data-active')
    ).toBe('true')
  })

  it('renders the empty placeholder when no assignees exist', async () => {
    mockBdAssigneeListAll.mockResolvedValue({ status: 'ok', data: [] })
    render(<Sidebar />)
    expect(
      await screen.findByTestId('sidebar-assignees-empty')
    ).toBeInTheDocument()
  })

  it('shows the error placeholder and renders no assignee rows when the issue dataset fails', async () => {
    // ponytail: cover the `throw r.error` branch in
    // `bdAssigneeListAll` queryFn (Sidebar.tsx line 177). Same
    // mock shape as the labels error path: when bd-side returns
    // `{status:'error', error: ...}` the queryFn throws and
    // react-query (test client: `retry: false`) transitions to
    // error state. The Sidebar renders
    // `sidebar-assignees-error` and no per-assignee buttons.
    mockBdAssigneeListAll.mockResolvedValue({
      status: 'error',
      error: { type: 'IoError', message: 'assignee boom' },
    })
    render(<Sidebar />)

    expect(
      await screen.findByTestId('sidebar-assignees-error')
    ).toBeInTheDocument()
    // No per-assignee buttons should render in the error state.
    // Regex is anchored to `sidebar-filter-assignee-` so it only
    // catches real assignee rows — the plural
    // `sidebar-assignees-error` placeholder does NOT match (it
    // has `assignees-`, not `filter-assignee-`).
    expect(screen.queryAllByTestId(/^sidebar-filter-assignee-/)).toHaveLength(0)
    // Loading placeholder never appears once the error fires.
    expect(
      screen.queryByTestId('sidebar-assignees-loading')
    ).not.toBeInTheDocument()
    expect(
      screen.queryByTestId('sidebar-assignees-empty')
    ).not.toBeInTheDocument()
  })
})

describe('Sidebar — no workspace', () => {
  it('runs no bd call for the facets when repoPath is null', async () => {
    useWorkspaceStore.setState({ repoPath: null })
    render(<Sidebar />)
    expect(
      await screen.findByTestId('sidebar-labels-empty')
    ).toBeInTheDocument()
    expect(screen.getByTestId('sidebar-assignees-empty')).toBeInTheDocument()
    expect(mockBdList).not.toHaveBeenCalled()
  })
})
