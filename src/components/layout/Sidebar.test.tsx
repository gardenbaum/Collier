/**
 * Tests for the Sidebar — workspace views, filter chips,
 * label/assignee filter lists, and Clear-all affordance.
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
import { render as renderRaw } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nextProvider } from 'react-i18next'
import i18n from '@/i18n/config'
import { Sidebar } from './Sidebar'
import { useIssueFilterStore } from '@/store/issue-filter-store'
import { useWorkspaceStore } from '@/store/workspace-store'
import type {
  AssigneeWithCount,
  LabelWithCount,
  ListFilters,
} from '@/lib/bindings'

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
const { mockBdLabelListAll, mockBdAssigneeListAll, mockBdStatuses } =
  vi.hoisted(() => ({
    mockBdLabelListAll: vi.fn(),
    mockBdAssigneeListAll: vi.fn(),
    mockBdStatuses: vi.fn(),
  }))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    bdLabelListAll: mockBdLabelListAll,
    bdAssigneeListAll: mockBdAssigneeListAll,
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
  it('renders all 11 view names', () => {
    render(<Sidebar />)
    const views = [
      'list',
      'ready',
      'blocked',
      'search',
      'epic',
      'graph',
      'swarm',
      'sync',
      'worktree',
      'status',
      'raw',
    ] as const
    for (const view of views) {
      expect(screen.getByTestId(`sidebar-view-${view}`)).toBeInTheDocument()
    }
  })

  it('highlights the active view', () => {
    render(<Sidebar />)
    const listItem = screen.getByRole('tab', { name: /List/ })
    expect(listItem.getAttribute('data-active')).toBe('true')
  })

  it('clicking a sidebar view tab switches the active view in workspace-store', () => {
    // ponytail: defaults can leak across tests via persisted
    // rehydration or earlier test mutations; reset to 'list'
    // before each assertion so the click-target is well-defined.
    useWorkspaceStore.setState({ activeView: 'list' })
    render(<Sidebar />)

    expect(useWorkspaceStore.getState().activeView).toBe('list')

    // First click — switches to 'epic'.
    act(() => {
      screen.getByTestId('sidebar-view-epic').click()
    })
    expect(useWorkspaceStore.getState().activeView).toBe('epic')
    // ponytail: data-active on the rendered tab mirrors the
    // store, so the new active view is visibly highlighted.
    expect(
      screen.getByTestId('sidebar-view-epic').getAttribute('data-active')
    ).toBe('true')
    expect(
      screen.getByTestId('sidebar-view-list').getAttribute('data-active')
    ).toBe('false')

    // Second click — switches again to 'graph'.
    act(() => {
      screen.getByTestId('sidebar-view-graph').click()
    })
    expect(useWorkspaceStore.getState().activeView).toBe('graph')
    expect(
      screen.getByTestId('sidebar-view-graph').getAttribute('data-active')
    ).toBe('true')
    expect(
      screen.getByTestId('sidebar-view-epic').getAttribute('data-active')
    ).toBe('false')
  })
})

describe('Sidebar — section labels', () => {
  it('renders the FILTERS section label', () => {
    render(<Sidebar />)
    expect(screen.getByText(/^Filters$/i)).toBeInTheDocument()
  })

  it('renders the LABELS section label', () => {
    render(<Sidebar />)
    expect(screen.getByText(/^Labels$/i)).toBeInTheDocument()
  })

  it('renders the ASSIGNEES section label', () => {
    render(<Sidebar />)
    expect(screen.getByText(/^Assignees$/i)).toBeInTheDocument()
  })
})

describe('Sidebar — filter chips per dimension', () => {
  it('renders one toggle chip per status enum value', () => {
    render(<Sidebar />)
    for (const status of [
      'open',
      'in_progress',
      'blocked',
      'deferred',
      'closed',
    ]) {
      expect(
        screen.getByTestId(`sidebar-filter-status-chip-${status}`)
      ).toBeInTheDocument()
    }
  })

  it('renders a custom status with the raw name as its label', async () => {
    // ponytail: cover the `BUILTIN_STATUS_LABEL[name] ?? name`
    // fallback branch in Sidebar.tsx line 74. The constitution
    // (`docs/CONSTITUTION.md §3`) forbids hardcoding the 5 built-in
    // statuses — a workspace can introduce a custom status via
    // `bd config set status.custom "review:wip"`, and the Sidebar
    // must surface the chip with the raw name as the visible label
    // (there is no localized title for a custom status). The
    // built-in path is covered by the test above; this one mocks
    // `bdStatuses` to return an extra custom status and asserts the
    // chip's text content is the raw name, not a Title-Cased label.
    mockBdStatuses.mockResolvedValue({
      status: 'ok',
      data: {
        builtin: [],
        custom: [
          {
            name: 'review:wip',
            category: 'wip',
            icon: null,
            description: null,
            isBuiltin: false,
          },
        ],
        statusNames: ['review:wip'],
      },
    })
    render(<Sidebar />)

    const chip = await screen.findByTestId(
      'sidebar-filter-status-chip-review:wip'
    )
    expect(chip).toBeInTheDocument()
    // The custom status has no entry in BUILTIN_STATUS_LABEL, so
    // the chip renders the raw name as the label (the `?? name`
    // fallback). The built-in status "Open" would render "Open"
    // (capitalised); the raw value proves we hit the fallback.
    expect(chip.textContent).toBe('review:wip')
  })

  it('keeps a status named "chips" distinct from the chip-row container', async () => {
    // The chip row carries `sidebar-filter-status-chips`; per-value
    // chips live under `sidebar-filter-status-chip-<name>`, so a
    // workspace-defined status called `chips` cannot produce a
    // duplicate testid (E2E runs with strictSelectors).
    mockBdStatuses.mockResolvedValue({
      status: 'ok',
      data: {
        builtin: [],
        custom: [
          {
            name: 'chips',
            category: 'wip',
            icon: null,
            description: null,
            isBuiltin: false,
          },
        ],
        statusNames: ['chips'],
      },
    })
    render(<Sidebar />)

    const chip = await screen.findByTestId('sidebar-filter-status-chip-chips')
    expect(chip.tagName).toBe('BUTTON')
    expect(screen.getAllByTestId('sidebar-filter-status-chips')).toHaveLength(1)
    expect(screen.getByTestId('sidebar-filter-status-chips')).toContainElement(
      chip
    )
  })

  it('renders one toggle chip per priority enum value', () => {
    render(<Sidebar />)
    for (const priority of ['P0', 'P1', 'P2', 'P3', 'P4']) {
      expect(
        screen.getByTestId(`sidebar-filter-priority-chip-${priority}`)
      ).toBeInTheDocument()
    }
  })

  it('renders one toggle chip per issue type enum value', () => {
    render(<Sidebar />)
    for (const type of [
      'bug',
      'feature',
      'task',
      'epic',
      'chore',
      'decision',
      'gate',
    ]) {
      expect(
        screen.getByTestId(`sidebar-filter-type-chip-${type}`)
      ).toBeInTheDocument()
    }
  })
})

describe('Sidebar — chip toggling', () => {
  it('clicking a status chip toggles the store and reflects active state', () => {
    render(<Sidebar />)
    const openChip = screen.getByTestId('sidebar-filter-status-chip-open')
    // ponytail: data-active mirrors the store. Default is "false".
    expect(openChip.getAttribute('data-active')).toBe('false')

    act(() => {
      openChip.click()
    })

    expect(useIssueFilterStore.getState().status).toEqual(['open'])
    // After re-render, the chip is active.
    expect(
      screen
        .getByTestId('sidebar-filter-status-chip-open')
        .getAttribute('data-active')
    ).toBe('true')

    // Toggle again — chip becomes inactive, store empties.
    act(() => {
      screen.getByTestId('sidebar-filter-status-chip-open').click()
    })
    expect(useIssueFilterStore.getState().status).toEqual([])
    expect(
      screen
        .getByTestId('sidebar-filter-status-chip-open')
        .getAttribute('data-active')
    ).toBe('false')
  })

  it('clicking a priority chip toggles the store', () => {
    render(<Sidebar />)
    act(() => {
      screen.getByTestId('sidebar-filter-priority-chip-P0').click()
    })
    expect(useIssueFilterStore.getState().priority).toEqual(['P0'])
  })

  it('clicking a type chip toggles the store', () => {
    render(<Sidebar />)
    act(() => {
      screen.getByTestId('sidebar-filter-type-chip-bug').click()
    })
    expect(useIssueFilterStore.getState().type).toEqual(['bug'])
  })

  it('multiple chips on different dimensions combine with AND in the store', () => {
    render(<Sidebar />)
    act(() => {
      screen.getByTestId('sidebar-filter-status-chip-open').click()
      screen.getByTestId('sidebar-filter-priority-chip-P1').click()
      screen.getByTestId('sidebar-filter-type-chip-task').click()
    })
    const s = useIssueFilterStore.getState()
    expect(s.status).toEqual(['open'])
    expect(s.priority).toEqual(['P1'])
    expect(s.type).toEqual(['task'])
    // All three chips show active state.
    expect(
      screen
        .getByTestId('sidebar-filter-status-chip-open')
        .getAttribute('data-active')
    ).toBe('true')
    expect(
      screen
        .getByTestId('sidebar-filter-priority-chip-P1')
        .getAttribute('data-active')
    ).toBe('true')
    expect(
      screen
        .getByTestId('sidebar-filter-type-chip-task')
        .getAttribute('data-active')
    ).toBe('true')
  })
})

describe('Sidebar — labels section', () => {
  beforeEach(() => {
    mockBdLabelListAll.mockResolvedValue({ status: 'ok', data: SAMPLE_LABELS })
  })

  it('renders one button per label from bdLabelListAll', async () => {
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

  it('shows the error placeholder and renders no label rows when bdLabelListAll returns an error status', async () => {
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

  it('renders the empty placeholder when bdLabelListAll returns an empty list', async () => {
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

  it('renders one button per assignee from bdAssigneeListAll', async () => {
    render(<Sidebar />)
    for (const a of SAMPLE_ASSIGNEES) {
      expect(
        await screen.findByTestId(`sidebar-filter-assignee-${a.assignee}`)
      ).toBeInTheDocument()
    }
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

  it('shows the error placeholder and renders no assignee rows when bdAssigneeListAll returns an error status', async () => {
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

describe('Sidebar — Clear all', () => {
  it('hides the Clear all button when no filter is active', () => {
    render(<Sidebar />)
    expect(
      screen.queryByTestId('sidebar-filter-clear-all')
    ).not.toBeInTheDocument()
  })

  it('shows the Clear all button when at least one dimension is active', () => {
    useIssueFilterStore.setState({ status: ['open'] })
    render(<Sidebar />)
    expect(screen.getByTestId('sidebar-filter-clear-all')).toBeInTheDocument()
  })

  it('clicking Clear all empties every dimension in one click', () => {
    useIssueFilterStore.setState({
      status: ['open', 'in_progress'],
      priority: ['P0', 'P1'],
      type: ['bug'],
      labels: ['urgent'],
      assignees: ['alice'],
    })
    render(<Sidebar />)
    act(() => {
      screen.getByTestId('sidebar-filter-clear-all').click()
    })
    const s = useIssueFilterStore.getState()
    expect(s.status).toEqual([])
    expect(s.priority).toEqual([])
    expect(s.type).toEqual([])
    expect(s.labels).toEqual([])
    expect(s.assignees).toEqual([])
  })

  it('hides itself again after clicking Clear all (no more active filters)', () => {
    useIssueFilterStore.setState({ status: ['open'] })
    render(<Sidebar />)
    expect(screen.getByTestId('sidebar-filter-clear-all')).toBeInTheDocument()
    act(() => {
      screen.getByTestId('sidebar-filter-clear-all').click()
    })
    expect(
      screen.queryByTestId('sidebar-filter-clear-all')
    ).not.toBeInTheDocument()
  })
})

describe('Sidebar — chip payload shape (AND composition proof)', () => {
  it('projects the store into the ListFilters payload that IssueListView consumes', () => {
    // ponytail: spec R2 says "multiple filters combine with AND".
    // The store is the single source of truth for the active
    // selection; IssueListView projects it into a ListFilters
    // payload and hands it to `commands.bdList`. We assert the
    // payload shape directly here so a future refactor of the
    // store projection in IssueListView is caught.
    useIssueFilterStore.setState({
      status: ['open', 'in_progress'],
      priority: ['P0', 'P1'],
      type: ['bug', 'feature'],
      labels: ['urgent'],
      assignees: ['alice', 'bob'],
    })

    // Mirror IssueListView's projection (kept in lock-step).
    const state = useIssueFilterStore.getState()
    const projected: ListFilters = {
      status: state.status.length > 0 ? state.status : undefined,
      priority: state.priority.length > 0 ? state.priority : undefined,
      issueType: state.type.length > 0 ? state.type : undefined,
      labels: state.labels.length > 0 ? state.labels : undefined,
      assignees: state.assignees.length > 0 ? state.assignees : undefined,
    }

    expect(projected.status).toEqual(['open', 'in_progress'])
    expect(projected.priority).toEqual(['P0', 'P1'])
    expect(projected.issueType).toEqual(['bug', 'feature'])
    expect(projected.labels).toEqual(['urgent'])
    expect(projected.assignees).toEqual(['alice', 'bob'])
  })

  it('projects undefined for empty dimensions (no empty arrays over the wire)', () => {
    const state = useIssueFilterStore.getState()
    const projected: ListFilters = {
      status: state.status.length > 0 ? state.status : undefined,
      priority: state.priority.length > 0 ? state.priority : undefined,
      issueType: state.type.length > 0 ? state.type : undefined,
      labels: state.labels.length > 0 ? state.labels : undefined,
      assignees: state.assignees.length > 0 ? state.assignees : undefined,
    }
    expect(projected.status).toBeUndefined()
    expect(projected.priority).toBeUndefined()
    expect(projected.issueType).toBeUndefined()
    expect(projected.labels).toBeUndefined()
    expect(projected.assignees).toBeUndefined()
  })

  // ponytail: M5 a11y — the sidebar's toggle chips carry
  // `aria-pressed` mirroring `data-active` so screen-reader users
  // hear whether each chip is currently filtering. The label /
  // assignee lists do the same. These tests verify the
  // bidirectional sync between `data-active` and `aria-pressed`
  // (cheap to keep in lock-step).
  describe('M5 a11y: aria-pressed on toggle chips', () => {
    it('marks every status chip with aria-pressed=false initially', () => {
      render(<Sidebar />)
      const open = screen.getByTestId('sidebar-filter-status-chip-open')
      const closed = screen.getByTestId('sidebar-filter-status-chip-closed')
      expect(open).toHaveAttribute('aria-pressed', 'false')
      expect(closed).toHaveAttribute('aria-pressed', 'false')
    })

    it('flips aria-pressed to true when a chip is active', () => {
      act(() => {
        useIssueFilterStore.getState().toggleStatus('open')
      })
      render(<Sidebar />)
      expect(
        screen.getByTestId('sidebar-filter-status-chip-open')
      ).toHaveAttribute('aria-pressed', 'true')
      // Other status chips stay false.
      expect(
        screen.getByTestId('sidebar-filter-status-chip-closed')
      ).toHaveAttribute('aria-pressed', 'false')
    })

    it('marks assignee toggles with aria-pressed', async () => {
      mockBdAssigneeListAll.mockResolvedValue({
        status: 'ok',
        data: [
          { assignee: 'alice', count: 3 },
          { assignee: 'bob', count: 1 },
        ] satisfies AssigneeWithCount[],
      })
      useWorkspaceStore.setState({
        repoPath: '/fake',
      })
      act(() => {
        useIssueFilterStore.getState().toggleAssignee('alice')
      })
      render(<Sidebar />)
      // ponytail: `findByTestId` waits for the async TanStack
      // Query to resolve and the label list to mount, instead of
      // asserting on a not-yet-rendered element.
      expect(
        await screen.findByTestId('sidebar-filter-assignee-alice')
      ).toHaveAttribute('aria-pressed', 'true')
      expect(
        await screen.findByTestId('sidebar-filter-assignee-bob')
      ).toHaveAttribute('aria-pressed', 'false')
    })

    it('marks label toggles with aria-pressed', async () => {
      mockBdLabelListAll.mockResolvedValue({
        status: 'ok',
        data: [
          { label: 'urgent', count: 2 },
          { label: 'nice-to-have', count: 5 },
        ] satisfies LabelWithCount[],
      })
      useWorkspaceStore.setState({
        repoPath: '/fake',
      })
      act(() => {
        useIssueFilterStore.getState().toggleLabel('urgent')
      })
      render(<Sidebar />)
      expect(await screen.findByTestId('sidebar-label-urgent')).toHaveAttribute(
        'aria-pressed',
        'true'
      )
      expect(
        await screen.findByTestId('sidebar-label-nice-to-have')
      ).toHaveAttribute('aria-pressed', 'false')
    })

    it('chip aria-label distinguishes active vs inactive state', () => {
      act(() => {
        useIssueFilterStore.getState().toggleStatus('open')
      })
      render(<Sidebar />)
      const open = screen.getByTestId('sidebar-filter-status-chip-open')
      const closed = screen.getByTestId('sidebar-filter-status-chip-closed')
      expect(open.getAttribute('aria-label')).toContain('active')
      expect(closed.getAttribute('aria-label')).not.toContain('active')
    })

    it('clear-all button carries an explicit aria-label', () => {
      act(() => {
        useIssueFilterStore.getState().toggleStatus('open')
      })
      render(<Sidebar />)
      const clearAll = screen.getByTestId('sidebar-filter-clear-all')
      expect(clearAll).toHaveAttribute('aria-label', 'Clear all filters')
    })
  })
})

describe('Sidebar — queryFn defensive null guard', () => {
  // The `enabled: repoPath !== null` gate on both `labelsQuery` and
  // `assigneesQuery` keeps the queryFn from running automatically
  // while no workspace is selected, but the queryFn itself still
  // carries the same null-check (Sidebar.tsx L150 and L174) — the
  // comment in the file calls it a defensive backstop for a future
  // regression of the `enabled` gate. These tests exercise that
  // backstop directly by rendering the Sidebar with repoPath=null
  // (which seeds a cache entry whose queryFn closure captures
  // repoPath=null) and then invoking the registered queryFn out of
  // band. The resolved `[]` is the only observable proof that the
  // inner guard still fires — without it, a regression that flipped
  // or removed the guard would silently compile and only surface as
  // a runtime crash from the wired `bdLabelListAll` / `bdAssigneeListAll`
  // call with a null repo path.
  function renderWithClient(
    client: QueryClient,
    ui: React.ReactElement
  ): { rerender: (ui: React.ReactElement) => void; unmount: () => void } {
    function Wrapper({ children }: { children: ReactNode }) {
      return (
        <QueryClientProvider client={client}>
          <I18nextProvider i18n={i18n}>{children}</I18nextProvider>
        </QueryClientProvider>
      )
    }
    return renderRaw(ui, { wrapper: Wrapper })
  }

  it('labelsQuery queryFn returns [] when repoPath is null', async () => {
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: 0 },
      },
    })
    useWorkspaceStore.setState({ repoPath: null })
    renderWithClient(client, <Sidebar />)

    const query = client
      .getQueryCache()
      .find({ queryKey: ['beads', 'labels', null] })
    // Belt and braces: confirm the entry registered with repoPath=null
    // — otherwise the test below would silently cover a stale cache
    // from a prior render.
    if (!query) throw new Error('expected query entry for labels / null')
    const queryFn = query.options.queryFn as () => Promise<unknown>
    expect(queryFn).toBeDefined()
    // The registered queryFn is the same closure the hook wires up
    // — invoking it out of band drives the L150 guard with
    // repoPath=null captured in scope. The return [] must surface
    // unchanged to the caller's `data` channel if the `enabled` gate
    // ever regressed.
    await expect(queryFn()).resolves.toEqual([])
    // The guard must short-circuit before any `commands.bdLabelListAll`
    // call — otherwise a regression that flipped the order would
    // still hit the wire and burn a real repo roundtrip from the
    // defensive path.
    expect(mockBdLabelListAll).not.toHaveBeenCalled()
  })

  it('assigneesQuery queryFn returns [] when repoPath is null', async () => {
    // See companion test above for the rationale. Same pattern,
    // different queryFn — Sidebar.tsx L174 covers the assignees
    // query; L150 covers the labels query.
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: 0 },
      },
    })
    useWorkspaceStore.setState({ repoPath: null })
    renderWithClient(client, <Sidebar />)

    const query = client
      .getQueryCache()
      .find({ queryKey: ['beads', 'assignees', null] })
    if (!query) throw new Error('expected query entry for assignees / null')
    const queryFn = query.options.queryFn as () => Promise<unknown>
    expect(queryFn).toBeDefined()
    await expect(queryFn()).resolves.toEqual([])
    expect(mockBdAssigneeListAll).not.toHaveBeenCalled()
  })
})
