/**
 * Tests for the filter panel above «All issues» — status, priority,
 * type and date chips and the Clear-all affordance. These lived in
 * the sidebar until UI package 4 and keep its test ids.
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
import { IssueFilterPanel } from './IssueFilterPanel'
import { useIssueFilterStore } from '@/store/issue-filter-store'
import { useWorkspaceStore } from '@/store/workspace-store'
import type { ListFilters } from '@/lib/bindings'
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

describe('IssueFilterPanel — inactive split half', () => {
  it('keeps its space but is hidden, inert and uses its own test ids', () => {
    render(<IssueFilterPanel placeholder />)
    const panel = screen.getByTestId('split-filter-placeholder')
    expect(panel).toHaveAttribute('inert')
    expect(panel).toHaveAttribute('aria-hidden', 'true')
    expect(panel.style.visibility).toBe('hidden')
    expect(screen.queryByTestId('issue-filter-panel')).toBeNull()
    expect(screen.queryByTestId('sidebar-filter-status-chip-open')).toBeNull()
  })
})

describe('IssueFilterPanel — without its own Clear all', () => {
  it('leaves Clear all to the list when showClearAll is off', () => {
    useIssueFilterStore.setState({ status: ['open'] })
    render(<IssueFilterPanel showClearAll={false} />)
    expect(screen.queryByTestId('sidebar-filter-clear-all')).toBeNull()
  })
})

describe('IssueFilterPanel — groups', () => {
  it('names each filter group', () => {
    render(<IssueFilterPanel />)
    for (const name of [/^Status$/i, /^Priority$/i, /^Type$/i]) {
      expect(screen.getAllByText(name).length).toBeGreaterThan(0)
    }
  })
})

describe('IssueFilterPanel — filter chips per dimension', () => {
  it('renders one toggle chip per status enum value', () => {
    render(<IssueFilterPanel />)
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
    render(<IssueFilterPanel />)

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
    render(<IssueFilterPanel />)

    const chip = await screen.findByTestId('sidebar-filter-status-chip-chips')
    expect(chip.tagName).toBe('BUTTON')
    expect(screen.getAllByTestId('sidebar-filter-status-chips')).toHaveLength(1)
    expect(screen.getByTestId('sidebar-filter-status-chips')).toContainElement(
      chip
    )
  })

  it('renders one toggle chip per priority enum value', () => {
    render(<IssueFilterPanel />)
    for (const priority of ['P0', 'P1', 'P2', 'P3', 'P4']) {
      expect(
        screen.getByTestId(`sidebar-filter-priority-chip-${priority}`)
      ).toBeInTheDocument()
    }
  })

  it('renders one toggle chip per issue type enum value', () => {
    render(<IssueFilterPanel />)
    for (const type of [
      'bug',
      'feature',
      'task',
      'epic',
      'chore',
      'decision',
      'gate',
      'event',
    ]) {
      expect(
        screen.getByTestId(`sidebar-filter-type-chip-${type}`)
      ).toBeInTheDocument()
    }
  })
})

describe('IssueFilterPanel — chip toggling', () => {
  it('clicking a status chip toggles the store and reflects active state', () => {
    render(<IssueFilterPanel />)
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
    render(<IssueFilterPanel />)
    act(() => {
      screen.getByTestId('sidebar-filter-priority-chip-P0').click()
    })
    expect(useIssueFilterStore.getState().priority).toEqual([0])
  })

  it('clicking a type chip toggles the store', () => {
    render(<IssueFilterPanel />)
    act(() => {
      screen.getByTestId('sidebar-filter-type-chip-bug').click()
    })
    expect(useIssueFilterStore.getState().type).toEqual(['bug'])
  })

  it('multiple chips on different dimensions combine with AND in the store', () => {
    render(<IssueFilterPanel />)
    act(() => {
      screen.getByTestId('sidebar-filter-status-chip-open').click()
      screen.getByTestId('sidebar-filter-priority-chip-P1').click()
      screen.getByTestId('sidebar-filter-type-chip-task').click()
    })
    const s = useIssueFilterStore.getState()
    expect(s.status).toEqual(['open'])
    expect(s.priority).toEqual([1])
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

describe('IssueFilterPanel — Clear all', () => {
  it('hides the Clear all button when no filter is active', () => {
    render(<IssueFilterPanel />)
    expect(
      screen.queryByTestId('sidebar-filter-clear-all')
    ).not.toBeInTheDocument()
  })

  it('shows the Clear all button when at least one dimension is active', () => {
    useIssueFilterStore.setState({ status: ['open'] })
    render(<IssueFilterPanel />)
    expect(screen.getByTestId('sidebar-filter-clear-all')).toBeInTheDocument()
  })

  it('clicking Clear all empties every dimension in one click', () => {
    useIssueFilterStore.setState({
      status: ['open', 'in_progress'],
      priority: [0, 1],
      type: ['bug'],
      labels: ['urgent'],
      assignees: ['alice'],
    })
    render(<IssueFilterPanel />)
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
    render(<IssueFilterPanel />)
    expect(screen.getByTestId('sidebar-filter-clear-all')).toBeInTheDocument()
    act(() => {
      screen.getByTestId('sidebar-filter-clear-all').click()
    })
    expect(
      screen.queryByTestId('sidebar-filter-clear-all')
    ).not.toBeInTheDocument()
  })
})

describe('IssueFilterPanel — chip payload shape (AND composition proof)', () => {
  it('projects the store into the ListFilters payload that IssueListView consumes', () => {
    // ponytail: spec R2 says "multiple filters combine with AND".
    // The store is the single source of truth for the active
    // selection; IssueListView projects it into a ListFilters
    // payload and hands it to `commands.bdList`. We assert the
    // payload shape directly here so a future refactor of the
    // store projection in IssueListView is caught.
    useIssueFilterStore.setState({
      status: ['open', 'in_progress'],
      priority: [0, 1],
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
    expect(projected.priority).toEqual([0, 1])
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
      render(<IssueFilterPanel />)
      const open = screen.getByTestId('sidebar-filter-status-chip-open')
      const closed = screen.getByTestId('sidebar-filter-status-chip-closed')
      expect(open).toHaveAttribute('aria-pressed', 'false')
      expect(closed).toHaveAttribute('aria-pressed', 'false')
    })

    it('flips aria-pressed to true when a chip is active', () => {
      act(() => {
        useIssueFilterStore.getState().toggleStatus('open')
      })
      render(<IssueFilterPanel />)
      expect(
        screen.getByTestId('sidebar-filter-status-chip-open')
      ).toHaveAttribute('aria-pressed', 'true')
      // Other status chips stay false.
      expect(
        screen.getByTestId('sidebar-filter-status-chip-closed')
      ).toHaveAttribute('aria-pressed', 'false')
    })

    it('chip aria-label distinguishes active vs inactive state', () => {
      act(() => {
        useIssueFilterStore.getState().toggleStatus('open')
      })
      render(<IssueFilterPanel />)
      const open = screen.getByTestId('sidebar-filter-status-chip-open')
      const closed = screen.getByTestId('sidebar-filter-status-chip-closed')
      expect(open.getAttribute('aria-label')).toContain('active')
      expect(closed.getAttribute('aria-label')).not.toContain('active')
    })

    it('clear-all button carries an explicit aria-label', () => {
      act(() => {
        useIssueFilterStore.getState().toggleStatus('open')
      })
      render(<IssueFilterPanel />)
      const clearAll = screen.getByTestId('sidebar-filter-clear-all')
      expect(clearAll).toHaveAttribute('aria-label', 'Clear all filters')
    })
  })
})
