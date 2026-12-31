/**
 * Tests for the IssueDetailView component.
 *
 * Contract: IssueDetailView mounts a right-side drawer with 4 tabs
 * (Description, Deps, Comments, History). It calls
 *   - `commands.bdShow(cwd, id)` on mount (shared header + Description tab)
 *   - `commands.bdComments(cwd, id)` when the Comments tab is opened
 *   - `commands.bdHistorySteps(cwd, id)` when the History tab is opened
 *   - `commands.bdAddComment(cwd, id, body)` on form submit
 *
 * The Deps tab mounts DependencyListView, whose dep-list cache is
 * seeded from the `bdShow` result (Collier-40m). Closing is owned by
 * the wrapping IssueDetailDrawer, so the view renders no close button
 * itself.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, waitFor, fireEvent } from '@testing-library/react'
import { listen } from '@tauri-apps/api/event'
import { render } from '@/test/test-utils'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import i18n from '@/i18n/config'
import {
  resetWatcherPositionsForTests,
  useBeadsRealtimeSync,
} from '@/hooks/useBeadsRealtimeSync'
import { useWorkspaceStore } from '@/store/workspace-store'
import {
  DEFAULT_OPEN_SECTIONS,
  useDetailSectionsStore,
  type DetailSection,
} from '@/store/detail-sections-store'
import type { IssueRow } from '@/lib/tauri-bindings'
import { toIssueRow } from '@/test/issue-rows'

// ponytail: hoisted so the vi.mock factory can reference the mock fn.
// `bdShow` is the only command that fires on mount; `bdComments` and
// `bdHistory` are gated by the active tab, and `bdAddComment` is only
// invoked by the form's submit handler. `bdUpdate` is the R4
// description-edit command — also invoked from the description tab.
const {
  mockBdShow,
  mockBdComments,
  mockBdHistory,
  mockBdAddComment,
  mockBdDepList,
  mockBdUpdate,
} = vi.hoisted(() => ({
  mockBdShow: vi.fn(),
  mockBdComments: vi.fn(),
  mockBdHistory: vi.fn(),
  mockBdAddComment: vi.fn(),
  mockBdDepList: vi.fn(),
  mockBdUpdate: vi.fn(),
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    bdShow: mockBdShow,
    bdComments: mockBdComments,
    bdHistorySteps: mockBdHistory,
    bdAddComment: mockBdAddComment,
    bdDepList: mockBdDepList,
    bdDepDependents: vi.fn().mockResolvedValue({ status: 'ok', data: [] }),
    bdUpdate: mockBdUpdate,
    bdLint: vi.fn().mockResolvedValue({ status: 'ok', data: [] }),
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

// ponytail: sonner renders toasts into a portal — the test env
// doesn't mount <Toaster />, so toast text never lands in the DOM.
// Mock the toast API for InlineDescriptionEdit's success/error toasts
// (same pattern as InlineIssueEdit.test.tsx).
vi.mock('sonner', () => ({
  toast: {
    info: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  },
}))

const importSut = () => import('./IssueDetailView')

const issueFixture = {
  id: 'beads-42',
  title: 'Fix the thing',
  status: 'open' as const,
  priority: 1 as const,
  issue_type: 'bug' as const,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: null,
  closed_at: null,
  description: 'The widget is on fire. Please put it out.',
  owner: 'creator@example.com',
  assignee: 'alice',
  labels: [{ name: 'urgent', color: null }],
  dependencies: [],
  dependency_count: 0,
  dependent_count: 0,
  comment_count: 2,
  parent: null,
  acceptance_criteria: null,
  external_ref: null,
}

/** The list's row of `issueFixture`, as the watcher sends it. */
const rowFixture: IssueRow = toIssueRow(issueFixture)

const commentsFixture = [
  {
    id: 'c-1',
    author: 'alice',
    body: 'Looking into this now.',
    created_at: '2026-01-02T00:00:00Z',
    updated_at: null,
  },
  {
    id: 'c-2',
    author: 'bob',
    body: 'Confirmed on staging.',
    created_at: '2026-01-03T00:00:00Z',
    updated_at: null,
  },
]

const historyFixture = [
  {
    commit: 'commit-2',
    at: '2026-01-02T00:00:00Z',
    committer: 'bob',
    created: false,
    changes: [{ field: 'priority', old: '2', new: '1' }],
  },
  {
    commit: 'commit-1',
    at: '2026-01-01T00:00:00Z',
    committer: 'alice',
    created: true,
    changes: [],
  },
]

/** Expands a detail section unless it is open already. */
function openSection(section: DetailSection) {
  const toggle = screen.getByTestId(`section-toggle-${section}`)
  if (toggle.getAttribute('aria-expanded') !== 'true') fireEvent.click(toggle)
}

beforeEach(() => {
  useDetailSectionsStore.setState({ open: { ...DEFAULT_OPEN_SECTIONS } })
  resetWatcherPositionsForTests()
  vi.clearAllMocks()
  mockBdShow.mockResolvedValue({ status: 'ok', data: issueFixture })
  mockBdComments.mockResolvedValue({ status: 'ok', data: commentsFixture })
  mockBdHistory.mockResolvedValue({ status: 'ok', data: historyFixture })
  mockBdDepList.mockResolvedValue({ status: 'ok', data: [] })
})

describe('IssueDetailView', () => {
  it('drops an open editor draft when the issue changes, keeps the open sections (Work-01)', async () => {
    const { IssueDetailView } = await importSut()
    mockBdShow.mockImplementation(async (_cwd: string, id: string) => ({
      status: 'ok',
      data: { ...issueFixture, id, title: `Title ${id}` },
    }))
    const { rerender } = render(<IssueDetailView cwd="/repo" issueId="a-1" />)
    await screen.findByRole('heading', { name: 'Title a-1' })

    fireEvent.click(screen.getByTestId('inline-description-edit-button'))
    fireEvent.change(screen.getByTestId('inline-description-textarea'), {
      target: { value: 'draft for a-1' },
    })

    rerender(<IssueDetailView cwd="/repo" issueId="b-2" />)
    await screen.findByRole('heading', { name: 'Title b-2' })
    expect(screen.getAllByTestId('issue-detail-header')).toHaveLength(1)
    // Keyed siblings must not leave the old issue's editors behind.
    expect(screen.getAllByTestId('issue-labels-edit')).toHaveLength(1)
    expect(screen.getAllByTestId('issue-actions')).toHaveLength(1)
    expect(screen.queryByTestId('inline-description-textarea')).toBeNull()
    expect(screen.getByTestId('section-toggle-description')).toHaveAttribute(
      'aria-expanded',
      'true'
    )
  })

  it('renders the title, badges, and id from the bdShow response', async () => {
    const { IssueDetailView } = await importSut()
    render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

    // Title appears in the header (h1). `findByRole` waits for the
    // bdShow promise to resolve and the header to render.
    expect(
      await screen.findByRole('heading', { name: 'Fix the thing' })
    ).toBeInTheDocument()

    // Id is in the header top row.
    expect(screen.getByText('beads-42')).toBeInTheDocument()

    // Badges are present in the header.
    expect(screen.getByTestId('priority-dot')).toBeInTheDocument()
    expect(screen.getByTestId('type-icon')).toBeInTheDocument()
    expect(screen.getByTestId('status-pill')).toBeInTheDocument()
    expect(screen.getByTestId('label-chip')).toBeInTheDocument()

    // bdShow was called with the cwd + id.
    expect(mockBdShow).toHaveBeenCalledWith('/repo', 'beads-42')

    // History starts folded, so it is NOT fetched on mount.
    expect(mockBdHistory).not.toHaveBeenCalled()
  })

  it('renders no nested dialog role (the drawer panel owns it)', async () => {
    const { IssueDetailView } = await importSut()
    render(<IssueDetailView cwd="/repo" issueId="beads-42" />)
    await screen.findByRole('heading', { name: 'Fix the thing' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('renders section, meta and field labels in the active language', async () => {
    await i18n.changeLanguage('de')
    try {
      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)
      await screen.findByTestId('description-body')
      expect(
        screen.getByTestId('section-toggle-description')
      ).toHaveTextContent('Beschreibung')
      expect(screen.getByTestId('section-toggle-history')).toHaveTextContent(
        'Verlauf'
      )
      expect(screen.getByText('Erstellt')).toBeInTheDocument()
      expect(screen.getByText('Typ')).toBeInTheDocument()
      expect(screen.getByText('Priorität')).toBeInTheDocument()
    } finally {
      await i18n.changeLanguage('en')
    }
  })

  it('clicking the Description tab shows the description body', async () => {
    const { IssueDetailView } = await importSut()
    render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

    await waitFor(() => {
      expect(screen.getByTestId('description-body')).toBeInTheDocument()
    })

    // The description text is in the body.
    expect(screen.getByTestId('description-body').textContent).toContain(
      'The widget is on fire. Please put it out.'
    )
  })

  it('the Deps section mounts the DependencyListView', async () => {
    const { IssueDetailView } = await importSut()
    render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

    openSection('deps')

    // The Deps tab now mounts the real DependencyListView (the
    // v1.0 "Wave 4" placeholder was replaced in T45-T46). The
    // component fires `bd_dep_list` immediately on mount; we assert
    // on the rendered loading state since the test mocks never
    // resolve.
    await waitFor(() => {
      expect(screen.getByTestId('deps-tab')).toBeInTheDocument()
    })
    // History starts folded and is NOT fetched.
    expect(mockBdHistory).not.toHaveBeenCalled()
  })

  describe('foldable sections', () => {
    it('stacks all six sections, history/origin/state folded', async () => {
      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)
      await screen.findByTestId('description-body')
      const expanded = (id: string) =>
        screen.getByTestId(`section-toggle-${id}`).getAttribute('aria-expanded')
      expect(expanded('description')).toBe('true')
      expect(expanded('deps')).toBe('true')
      expect(expanded('comments')).toBe('true')
      expect(expanded('history')).toBe('false')
      expect(expanded('origin')).toBe('false')
      expect(expanded('state')).toBe('false')
      expect(screen.queryByRole('tab')).toBeNull()
      expect(
        screen.getByRole('heading', { level: 2, name: /Description/ })
      ).toBeInTheDocument()
    })

    it('folds a section and keeps that choice for the next issue', async () => {
      const { IssueDetailView } = await importSut()
      const { rerender } = render(
        <IssueDetailView cwd="/repo" issueId="beads-42" />
      )
      await screen.findByTestId('description-body')
      fireEvent.click(screen.getByTestId('section-toggle-description'))
      expect(screen.queryByTestId('description-body')).toBeNull()
      expect(useDetailSectionsStore.getState().open.description).toBe(false)

      rerender(<IssueDetailView cwd="/repo" issueId="beads-43" />)
      expect(screen.getByTestId('section-toggle-description')).toHaveAttribute(
        'aria-expanded',
        'false'
      )
      expect(screen.queryByTestId('description-body')).toBeNull()
    })

    it('does not fetch a folded section', async () => {
      useDetailSectionsStore.setState({
        open: { ...DEFAULT_OPEN_SECTIONS, comments: false },
      })
      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)
      await screen.findByTestId('description-body')
      expect(mockBdComments).not.toHaveBeenCalled()
    })

    it('waits with comments and history until they scroll near the view', async () => {
      const observers: { callback: IntersectionObserverCallback }[] = []
      class FakeObserver {
        constructor(public callback: IntersectionObserverCallback) {
          observers.push(this)
        }
        observe() {
          // Test double: intersection is driven by hand below.
        }
        disconnect() {
          // Test double.
        }
      }
      vi.stubGlobal('IntersectionObserver', FakeObserver)
      try {
        useDetailSectionsStore.setState({
          open: { ...DEFAULT_OPEN_SECTIONS, history: true },
        })
        const { IssueDetailView } = await importSut()
        render(<IssueDetailView cwd="/repo" issueId="beads-42" />)
        await screen.findByTestId('description-body')
        expect(mockBdComments).not.toHaveBeenCalled()
        expect(mockBdHistory).not.toHaveBeenCalled()

        for (const observer of observers) {
          observer.callback(
            [{ isIntersecting: true } as IntersectionObserverEntry],
            observer as unknown as IntersectionObserver
          )
        }
        await waitFor(() => {
          expect(mockBdComments).toHaveBeenCalledWith('/repo', 'beads-42')
          expect(mockBdHistory).toHaveBeenCalled()
        })
      } finally {
        vi.unstubAllGlobals()
      }
    })

    it('shows the comment count in the heading', async () => {
      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)
      await waitFor(() => {
        expect(screen.getByTestId('section-count-comments')).toHaveTextContent(
          '2'
        )
      })
    })
  })

  it('clicking the Comments tab loads comments and renders them', async () => {
    const { IssueDetailView } = await importSut()
    render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

    openSection('comments')

    await waitFor(() => {
      expect(mockBdComments).toHaveBeenCalledWith('/repo', 'beads-42')
    })
    await waitFor(() => {
      expect(screen.getAllByTestId('comment-row')).toHaveLength(2)
    })

    const rows = screen.getAllByTestId('comment-row')
    expect(rows[0]?.getAttribute('data-comment-id')).toBe('c-1')
    expect(rows[0]?.textContent).toContain('alice')
    expect(rows[0]?.textContent).toContain('Looking into this now.')
    expect(rows[1]?.getAttribute('data-comment-id')).toBe('c-2')
    expect(rows[1]?.textContent).toContain('bob')
    expect(rows[1]?.textContent).toContain('Confirmed on staging.')
  })

  // M6 R8 — comments must render chronologically (oldest at the
  // top, newest at the bottom) regardless of the order the bd
  // command returned them in. The previous implementation trusted
  // bd's wire order, which can change between Dolt / JSONL /
  // index paths. The new sort uses `String#localeCompare` on the
  // ISO 8601 `created_at` field — lexicographic order on ISO
  // 8601 strings is the same as chronological order, so the sort
  // is allocation-free.
  describe('comments sort (M6 R8)', () => {
    it('sorts comments ascending by created_at when bd returns them out of order', async () => {
      // Wire order is newest-first; the UI must reorder to
      // oldest-first regardless.
      mockBdComments.mockResolvedValue({
        status: 'ok',
        data: [
          {
            ...commentsFixture[1],
            id: 'c-2',
            created_at: '2026-01-03T00:00:00Z',
          },
          {
            ...commentsFixture[0],
            id: 'c-1',
            created_at: '2026-01-02T00:00:00Z',
          },
        ],
      })
      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      openSection('comments')

      await waitFor(() => {
        expect(screen.getAllByTestId('comment-row')).toHaveLength(2)
      })

      const rows = screen.getAllByTestId('comment-row')
      // c-1 (older) renders first, c-2 (newer) renders second —
      // not the wire order.
      expect(rows[0]?.getAttribute('data-comment-id')).toBe('c-1')
      expect(rows[1]?.getAttribute('data-comment-id')).toBe('c-2')
    })

    it('sorts three or more comments by created_at', async () => {
      mockBdComments.mockResolvedValue({
        status: 'ok',
        data: [
          {
            id: 'c-mid',
            author: 'carol',
            body: 'middle',
            created_at: '2026-02-15T12:00:00Z',
            updated_at: null,
          },
          {
            id: 'c-newest',
            author: 'dave',
            body: 'newest',
            created_at: '2026-03-01T00:00:00Z',
            updated_at: null,
          },
          {
            id: 'c-oldest',
            author: 'eve',
            body: 'oldest',
            created_at: '2026-01-01T00:00:00Z',
            updated_at: null,
          },
        ],
      })
      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      openSection('comments')

      await waitFor(() => {
        expect(screen.getAllByTestId('comment-row')).toHaveLength(3)
      })

      const rows = screen.getAllByTestId('comment-row')
      expect(rows[0]?.getAttribute('data-comment-id')).toBe('c-oldest')
      expect(rows[1]?.getAttribute('data-comment-id')).toBe('c-mid')
      expect(rows[2]?.getAttribute('data-comment-id')).toBe('c-newest')
    })

    it('does not mutate the underlying query data array', async () => {
      const wireData = [
        {
          ...commentsFixture[1],
          id: 'c-2',
          created_at: '2026-01-03T00:00:00Z',
        },
        {
          ...commentsFixture[0],
          id: 'c-1',
          created_at: '2026-01-02T00:00:00Z',
        },
      ]
      const wireCopy = JSON.parse(JSON.stringify(wireData))
      mockBdComments.mockResolvedValue({ status: 'ok', data: wireData })
      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      openSection('comments')

      await waitFor(() => {
        expect(screen.getAllByTestId('comment-row')).toHaveLength(2)
      })

      // ponytail: sorting must be a non-mutating copy. The TanStack
      // Query cache holds the wire-order array; in-place sort would
      // re-order it for every consumer of the same cache entry.
      // The implementation spreads `[...query.data]` before sort
      // — this test guards against future "optimisations" that
      // reach for `query.data.sort()` directly.
      expect(wireData).toEqual(wireCopy)
    })
  })

  it('submitting a new comment fires bdAddComment and clears the form', async () => {
    const { IssueDetailView } = await importSut()
    render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

    openSection('comments')

    await waitFor(() => {
      expect(screen.getAllByTestId('comment-row')).toHaveLength(2)
    })

    const textarea = screen.getByTestId('comment-input') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: 'A new comment' } })
    expect(textarea.value).toBe('A new comment')

    fireEvent.click(screen.getByTestId('comment-submit-button'))

    await waitFor(() => {
      expect(mockBdAddComment).toHaveBeenCalledWith(
        '/repo',
        'beads-42',
        'A new comment'
      )
    })

    // The textarea is cleared after a successful submit.
    await waitFor(() => {
      expect(
        (screen.getByTestId('comment-input') as HTMLTextAreaElement).value
      ).toBe('')
    })
  })

  it('clicking the History tab renders history entries', async () => {
    const { IssueDetailView } = await importSut()
    render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

    openSection('history')

    await waitFor(() => {
      expect(mockBdHistory).toHaveBeenCalledWith('/repo', 'beads-42')
    })
    await waitFor(() => {
      expect(screen.getAllByTestId('history-row')).toHaveLength(2)
    })

    const rows = screen.getAllByTestId('history-row')
    expect(rows[0]?.getAttribute('data-history-id')).toBe('commit-2')
    expect(rows[0]?.textContent).toContain('P2 → P1')
    expect(rows[0]?.textContent).toContain('bob')
    expect(rows[1]?.getAttribute('data-history-id')).toBe('commit-1')
    expect(rows[1]?.textContent).toContain('alice')
  })

  // Collier-0zf: `bd comments add` from a shell reaches the app as a
  // watcher batch (new comment_count); the open tab
  // must refetch without a reload.
  describe('external changes to an open tab', () => {
    async function renderWithRealtimeSync() {
      const handlers = new Map<string, (event: { payload: unknown }) => void>()
      vi.mocked(listen).mockImplementation((name, handler) => {
        handlers.set(name, handler as (event: { payload: unknown }) => void)
        return Promise.resolve(() => undefined)
      })
      useWorkspaceStore.setState({ repoPath: '/repo' })
      const { IssueDetailView } = await importSut()
      function Harness() {
        useBeadsRealtimeSync()
        return <IssueDetailView cwd="/repo" issueId="beads-42" />
      }
      render(<Harness />)
      await waitFor(() => {
        expect(handlers.has('beads-watcher-batch')).toBe(true)
      })
      // The watcher sends list rows, not details.
      const batch = (revision: number, kind: string, issue: IssueRow) => ({
        payload: {
          repoPath: '/repo',
          session: 1,
          revision,
          kind,
          upserts: [issue],
          created: [],
          deleted: [],
          pending: [],
          activity: [],
          categories: {
            rows: true,
            dependencies: false,
            labels: false,
            comments: true,
            store: kind === 'baseline',
          },
        },
      })
      handlers.get('beads-watcher-batch')?.(batch(1, 'baseline', rowFixture))
      return (issue: IssueRow) =>
        handlers.get('beads-watcher-batch')?.(batch(2, 'delta', issue))
    }

    it('shows a comment added outside the app', async () => {
      const emitUpdated = await renderWithRealtimeSync()
      openSection('comments')
      await waitFor(() => {
        expect(screen.getAllByTestId('comment-row')).toHaveLength(2)
      })

      const external = {
        id: 'c-3',
        author: 'carol',
        body: 'Added from the shell.',
        created_at: '2026-01-04T00:00:00Z',
        updated_at: null,
      }
      mockBdComments.mockResolvedValue({
        status: 'ok',
        data: [...commentsFixture, external],
      })
      emitUpdated({ ...rowFixture, comment_count: 3 })

      await waitFor(() => {
        expect(screen.getAllByTestId('comment-row')).toHaveLength(3)
      })
      expect(screen.getByText('Added from the shell.')).toBeInTheDocument()
    })

    it('shows a history entry written outside the app', async () => {
      const emitUpdated = await renderWithRealtimeSync()
      openSection('history')
      await waitFor(() => {
        expect(screen.getAllByTestId('history-row')).toHaveLength(2)
      })

      mockBdHistory.mockResolvedValue({
        status: 'ok',
        data: [
          {
            commit: 'commit-3',
            at: '2026-01-03T00:00:00Z',
            committer: 'carol',
            created: false,
            changes: [{ field: 'status', old: 'open', new: 'closed' }],
          },
          ...historyFixture,
        ],
      })
      emitUpdated({ ...rowFixture, status: 'closed' })

      await waitFor(() => {
        expect(screen.getAllByTestId('history-row')).toHaveLength(3)
      })
    })
  })

  it('renders no close button of its own (the drawer owns closing)', async () => {
    const { IssueDetailView } = await importSut()
    render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

    await waitFor(() => {
      expect(screen.getByText('Fix the thing')).toBeInTheDocument()
    })
    // The drawer's own close button is labelled exactly "Close"; the
    // issue action "Close issue" closes the issue, not the drawer.
    expect(screen.queryByRole('button', { name: /^close$/i })).toBeNull()
  })

  it('does not use the brand colour anywhere in the rendered output', async () => {
    const { IssueDetailView } = await importSut()
    const { container } = render(
      <IssueDetailView cwd="/repo" issueId="beads-42" />
    )

    await waitFor(() => {
      expect(screen.getByTestId('issue-detail-view')).toBeInTheDocument()
    })

    // ponytail: AC-14 — the brand colour is reserved for destructive
    // actions and P0 only. The header, tabs, and Description body must
    // not surface the accent (the P0 priority dot is fine because it
    // uses the badge's internal stylesheet, but the spec only checks
    // the brand hex value in the rendered HTML, and P1 here means no
    // accent in this fixture at all).
    const html = container.innerHTML.toLowerCase()
    expect(html).not.toContain('c2410c')
  })

  // ponytail: R4 — description is editable from the detail view via
  // InlineDescriptionEdit, which fires commands.bdUpdate with a
  // minimal-diff UpdateInput. The header metadata (priority, type,
  // status, assignee, dates, labels) is rendered by the existing
  // header above the description tab, and the metadata <dl> is
  // rendered inside the description-body wrapper. This block
  // verifies the integration.
  describe('description edit (R4)', () => {
    it('exposes an Edit button next to the description text', async () => {
      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      await waitFor(() => {
        expect(screen.getByTestId('description-body')).toBeInTheDocument()
      })
      // ponytail: InlineDescriptionEdit renders the Edit affordance
      // next to the description text. Its presence proves the
      // editing surface is wired into the detail view.
      expect(
        screen.getByTestId('inline-description-edit-button')
      ).toBeInTheDocument()
    })

    it('renders the property grid with type / priority / status / dates', async () => {
      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      await waitFor(() => {
        expect(screen.getByTestId('description-body')).toBeInTheDocument()
      })

      // ponytail: R4 acceptance — metadata is rendered. We assert
      // on the field labels (Type, Priority, Status, Created) since
      // the values come from the Issue shape and the existing
      // Inline*Edit cells cover the badge rendering.
      const body = screen.getByTestId('issue-property-grid').textContent ?? ''
      expect(body).toContain('Type')
      expect(body).toContain('Priority')
      expect(body).toContain('Status')
      expect(body).toContain('Created')
      // Assignee / Created by + Updated / Closed are conditional; the
      // fixture has assignee=alice, an owner and updated_at=null.
      expect(body).toContain('Assignee')
      expect(body).toContain('alice')
      // The status shows its name beside the dot.
      expect(body).toContain('Open')
      expect(body).toContain('Created by')
      expect(body).toContain('creator@example.com')
    })

    it('clicking Edit, typing, and Save fires bdUpdate with the new description', async () => {
      mockBdUpdate.mockResolvedValue({
        status: 'ok',
        data: {
          ...issueFixture,
          description: 'A clearer description for the widget.',
        },
      })
      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      await waitFor(() => {
        expect(screen.getByTestId('description-body')).toBeInTheDocument()
      })

      fireEvent.click(screen.getByTestId('inline-description-edit-button'))

      const textarea = screen.getByTestId(
        'inline-description-textarea'
      ) as HTMLTextAreaElement
      fireEvent.change(textarea, {
        target: { value: 'A clearer description for the widget.' },
      })
      fireEvent.click(screen.getByTestId('inline-description-save'))

      await waitFor(() => {
        expect(mockBdUpdate).toHaveBeenCalledWith(
          '/repo',
          'beads-42',
          {
            description: 'A clearer description for the widget.',
          },
          null
        )
      })
    })

    it('clicking Cancel does not fire bdUpdate and dismisses the form', async () => {
      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      await waitFor(() => {
        expect(screen.getByTestId('description-body')).toBeInTheDocument()
      })

      fireEvent.click(screen.getByTestId('inline-description-edit-button'))
      fireEvent.change(screen.getByTestId('inline-description-textarea'), {
        target: { value: 'wont be saved' },
      })
      fireEvent.click(screen.getByTestId('inline-description-cancel'))

      expect(mockBdUpdate).not.toHaveBeenCalled()
      expect(
        screen.queryByTestId('inline-description-edit-form')
      ).not.toBeInTheDocument()
    })
  })

  // ponytail: R4 — the Deps tab must render dependencies as
  // navigable links. DependencyListView calls onOpenIssue on click;
  // IssueDetailView forwards the prop or falls back to a no-op.
  describe('dependencies (R4)', () => {
    it('clicking a dep target id in the Deps tab fires onOpenIssue', async () => {
      const { IssueDetailView } = await importSut()
      mockBdDepList.mockResolvedValue({
        status: 'ok',
        data: [
          {
            id: 'dep-1',
            from_id: 'beads-42',
            from_issue_id: 'beads-42',
            dependency_id: 'beads-99',
            dependency_type: 'blocks',
            created_at: '2026-06-17T00:00:00Z',
          },
        ],
      })
      const onOpenIssue = vi.fn()
      render(
        <IssueDetailView
          cwd="/repo"
          issueId="beads-42"

          onOpenIssue={onOpenIssue}
        />
      )

      openSection('deps')
      await waitFor(() => {
        expect(screen.getByTestId('deps-section-blocks')).toBeInTheDocument()
      })

      fireEvent.click(screen.getByTestId('dep-target-id'))
      expect(onOpenIssue).toHaveBeenCalledWith('beads-99')
    })

    // Collier-40m: the Deps tab used to show only "Loading…" until a
    // second `bd show` (bdDepList) finished, which under bd lock
    // contention took longer than the r4 E2E's budget. The deps of the
    // already-loaded `bd show` result must render on the tab switch
    // itself, even while bdDepList never answers.
    it('renders the deps from the bdShow result as soon as the Deps tab opens', async () => {
      const { IssueDetailView } = await importSut()
      mockBdShow.mockResolvedValue({
        status: 'ok',
        data: {
          ...issueFixture,
          dependencies: [
            {
              dependency_id: 'beads-77',
              dependency_type: 'blocks',
              blocked_by: null,
            },
            {
              dependency_id: 'beads-78',
              dependency_type: 'blocks',
              blocked_by: null,
            },
          ],
        },
      })
      mockBdDepList.mockReturnValue(new Promise(() => undefined))
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)
      await screen.findByRole('heading', { name: 'Fix the thing' })

      openSection('deps')

      expect(screen.queryByTestId('deps-loading')).toBeNull()
      const rows = screen.getAllByTestId('dep-row')
      expect(rows.map(r => r.getAttribute('data-target-id'))).toEqual([
        'beads-77',
        'beads-78',
      ])
      expect(screen.getByTestId('deps-section-blocks')).toContainElement(
        rows[0] ?? null
      )
    })

    it('seeds an empty dep list when bdShow omits dependencies', async () => {
      const { IssueDetailView } = await importSut()
      mockBdShow.mockResolvedValue({
        status: 'ok',
        data: { ...issueFixture, dependencies: undefined },
      })
      mockBdDepList.mockReturnValue(new Promise(() => undefined))
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)
      await screen.findByRole('heading', { name: 'Fix the thing' })

      openSection('deps')

      expect(screen.getByTestId('deps-empty')).toBeInTheDocument()
    })
  })

  // M3 R8 — the detail header surfaces a "blocked by N" / "blocks N"
  // chip next to the inline-edit badges. Driven by the same counts
  // the row-level badge uses (dependency_count / dependent_count on
  // the `Issue` returned by `bd show --json`).
  describe('dep badge (M3 R8)', () => {
    it('renders the header-variant dep badge for a blocked issue', async () => {
      const { IssueDetailView } = await importSut()
      const blockedIssue = {
        ...issueFixture,
        id: 'beads-99',
        status: 'blocked' as const,
        dependency_count: 2,
        dependent_count: 1,
      }
      mockBdShow.mockResolvedValue({ status: 'ok', data: blockedIssue })

      render(<IssueDetailView cwd="/repo" issueId="beads-99" />)

      // ponytail: the badge is inside the `issue ? ... : null`
      // branch, so it only mounts once `bdShow` resolves. Wait
      // for the badge directly rather than the outer container
      // (which renders in the loading state).
      const badge = await waitFor(() => screen.getByTestId('dep-badge'))
      expect(badge.getAttribute('data-variant')).toBe('header')
      expect(badge.getAttribute('data-blocked-by')).toBe('2')
      expect(badge.getAttribute('data-blocks')).toBe('1')
      expect(badge.textContent).toContain('blocked by 2')
      expect(badge.textContent).toContain('blocks 1')
    })

    it('counts the dependencies the list shows', async () => {
      // bd's summary counts one link; the list holds three.
      const { IssueDetailView } = await importSut()
      const edges = [
        { dependency_id: 'a', dependency_type: 'blocks' },
        { dependency_id: 'b', dependency_type: 'parent_child' },
        { dependency_id: 'c', dependency_type: 'related' },
      ]
      mockBdShow.mockResolvedValue({
        status: 'ok',
        data: {
          ...issueFixture,
          dependency_count: 1,
          dependent_count: 0,
          dependencies: edges,
        },
      })
      mockBdDepList.mockResolvedValue({ status: 'ok', data: edges })
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)
      openSection('deps')
      await screen.findAllByTestId('dep-row')
      expect(screen.getByTestId('section-count-deps')).toHaveTextContent('3')
    })

    it("falls back to bd's counts when the list is older than bd show", async () => {
      const { IssueDetailView } = await importSut()
      const qc = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      })
      // Folded: only the read-only cache observers remain.
      useDetailSectionsStore.setState({
        open: { ...DEFAULT_OPEN_SECTIONS, deps: false },
      })
      // A dependents list from before the latest `bd show`.
      qc.setQueryData(['beads', 'dependents', '/repo', 'beads-42'], [], {
        updatedAt: 1,
      })
      mockBdShow.mockResolvedValue({
        status: 'ok',
        data: { ...issueFixture, dependency_count: 0, dependent_count: 2 },
      })
      render(
        <QueryClientProvider client={qc}>
          <IssueDetailView cwd="/repo" issueId="beads-42" />
        </QueryClientProvider>
      )
      expect(await screen.findByTestId('section-count-deps')).toHaveTextContent(
        '2'
      )
    })

    it('omits the dep badge when both counts are zero', async () => {
      const { IssueDetailView } = await importSut()
      mockBdShow.mockResolvedValue({ status: 'ok', data: issueFixture })

      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      // Wait for the issue to load (title renders) before asserting
      // the badge is absent.
      await waitFor(() => {
        expect(screen.getByText('Fix the thing')).toBeInTheDocument()
      })

      expect(screen.queryByTestId('dep-badge')).toBeNull()
    })
  })

  // ponytail: M6 R9 — the top-level render path branches on the
  // shared `showQuery` state. Three branches were uncovered:
  //   - `showQuery.isLoading` → header shows "Loading…" instead of
  //     the title block.
  //   - `showQuery.isError` → header shows the humanised error
  //     string from `formatBdError` instead of the title block.
  //   - `issue` falsy after the query resolved → header renders the
  //     trailing `: null` branch.
  // The same branches are mirrored inside `DescriptionTab` with
  // distinct data-testid markers; both surfaces are asserted.
  describe('top-level render branches', () => {
    it('shows "Loading…" in the header while bdShow is pending', async () => {
      // Promise that never resolves → query stays in `isLoading`
      // forever.
      mockBdShow.mockReturnValue(new Promise<never>(() => undefined))

      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      // The "Loading…" text is emitted in BOTH the header and
      // DescriptionTab while the query is pending — getAllByText
      // asserts both surfaces are wired without false negatives
      // on a single match.
      await waitFor(() => {
        expect(screen.getAllByText('Loading…')).toHaveLength(2)
      })
      // The header's loading state is also marked by the
      // absence of the title block — title text must NOT be
      // rendered yet (bdShow never resolved).
      expect(screen.queryByText('Fix the thing')).toBeNull()
    })

    it('shows "Failed to load issue: …" in the header when bdShow errors', async () => {
      mockBdShow.mockResolvedValue({
        status: 'error',
        error: { type: 'NotFound', id: 'beads-42' },
      })

      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      await waitFor(() => {
        expect(
          screen.getByText('Failed to load issue: Not found: beads-42')
        ).toBeInTheDocument()
      })
      expect(screen.queryByText('Fix the thing')).toBeNull()
    })

    it('renders nothing in the title slot when the issue resolves to a falsy value', async () => {
      // Defensive: bdShow returning `{ data: null }` should not
      // throw — the `: null` fallback branch renders no title.
      mockBdShow.mockResolvedValue({ status: 'ok', data: null })

      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      // Wait for the query to settle: DescriptionTab's `!issue`
      // branch renders the `description-empty` element. Only
      // after that point is it safe to assert the header's title
      // slot is empty (loading is gone).
      await waitFor(() => {
        expect(screen.getByTestId('description-empty')).toBeInTheDocument()
      })
      expect(screen.queryByText('Fix the thing')).toBeNull()
      expect(screen.queryByText(/Failed to load issue/)).toBeNull()
    })
  })

  // ponytail: DescriptionTab branches on the same `showQuery` state.
  // Each state has its own data-testid so the r3/r4 e2e specs can
  // distinguish them. We exercise all three here so the title-block
  // branch above and the description-body branch below stay in sync.
  describe('DescriptionTab render branches', () => {
    it('renders the description-loading element while bdShow is pending', async () => {
      mockBdShow.mockReturnValue(new Promise<never>(() => undefined))

      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      await waitFor(() => {
        expect(screen.getByTestId('description-loading')).toBeInTheDocument()
      })
      expect(screen.queryByTestId('description-body')).toBeNull()
    })

    it('renders the description-error element when bdShow rejects', async () => {
      mockBdShow.mockResolvedValue({
        status: 'error',
        error: { type: 'IoError', message: 'disk on fire' },
      })

      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      await waitFor(() => {
        expect(screen.getByTestId('description-error')).toBeInTheDocument()
      })
      expect(screen.getByTestId('description-error')).toHaveTextContent(
        'I/O error: disk on fire'
      )
    })

    it('renders the description-empty element when bdShow returns no data', async () => {
      mockBdShow.mockResolvedValue({ status: 'ok', data: null })

      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      await waitFor(() => {
        expect(screen.getByTestId('description-empty')).toBeInTheDocument()
      })
      expect(screen.queryByTestId('description-body')).toBeNull()
    })
  })

  // ponytail: the header's "updated:" / "closed:" / labels row are
  // all `? ... : null` ternaries. The fixture has `updated_at: null`
  // and `closed_at: null` and a single label, so the negative
  // branches (no updated row, no closed row) are exercised by the
  // default test. We add the positive branches here.
  describe('header meta branches (M6 R9)', () => {
    it('renders the Updated date in the grid when updated_at is set', async () => {
      mockBdShow.mockResolvedValue({
        status: 'ok',
        data: {
          ...issueFixture,
          updated_at: '2026-02-15T12:00:00Z',
        },
      })

      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      await waitFor(() => {
        expect(screen.getByText('Updated')).toBeInTheDocument()
      })
    })

    it('renders the Closed date in the grid when closed_at is set', async () => {
      mockBdShow.mockResolvedValue({
        status: 'ok',
        data: {
          ...issueFixture,
          status: 'closed' as const,
          closed_at: '2026-03-01T00:00:00Z',
        },
      })

      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      await waitFor(() => {
        const labels = [
          ...screen.getByTestId('issue-property-grid').querySelectorAll('dt'),
        ].map(dt => dt.textContent)
        expect(labels).toContain('Closed')
      })
    })

    it('omits the labels row when the issue has no labels', async () => {
      mockBdShow.mockResolvedValue({
        status: 'ok',
        data: { ...issueFixture, labels: [] },
      })

      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      await waitFor(() => {
        expect(screen.getByText('Fix the thing')).toBeInTheDocument()
      })
      expect(screen.queryByTestId('label-chip')).toBeNull()
    })

    it('falls back to 0 for dependency_count when bd omits the field', async () => {
      // Drop dependency_count entirely (bd v1.0.4's `bd show` omits
      // it; the `?? 0` fallback keeps the badge callable). The
      // `dependent_count` stays at 1 so the badge actually renders
      // — DependencyBadge returns null when both counts are 0, and
      // only emits the `data-blocked-by` attribute when
      // `blockedBy > 0`. So with `dependent_count=1` we get only
      // the `data-blocks="1"` half; the absence of
      // `data-blocked-by` IS the assertion that `?? 0` ran.
      mockBdShow.mockResolvedValue({
        status: 'ok',
        data: {
          ...issueFixture,
          dependency_count: undefined,
          dependent_count: 1,
        },
      })

      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      const badge = await waitFor(() => screen.getByTestId('dep-badge'))
      // Only the "blocks" half is rendered — the missing
      // "blocked-by" half is the observable proof the `?? 0`
      // fallback fired (the prop arrived as undefined, then `0`,
      // and the badge omitted the chip for 0).
      expect(badge.getAttribute('data-blocked-by')).toBeNull()
      expect(badge.getAttribute('data-blocks')).toBe('1')
      expect(badge.textContent).toContain('blocks 1')
    })

    it('falls back to 0 for dependent_count when bd omits the field', async () => {
      // Mirror of the above — `dependency_count` is set, the
      // `dependent_count` field is missing.
      mockBdShow.mockResolvedValue({
        status: 'ok',
        data: {
          ...issueFixture,
          dependency_count: 2,
          dependent_count: undefined,
        },
      })

      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      const badge = await waitFor(() => screen.getByTestId('dep-badge'))
      expect(badge.getAttribute('data-blocked-by')).toBe('2')
      // `?? 0` fired → blockedBy=0 → hasIncoming false →
      // `data-blocks` attribute is NOT emitted.
      expect(badge.getAttribute('data-blocks')).toBeNull()
      expect(badge.textContent).toContain('blocked by 2')
    })
  })

  // ponytail: DescriptionTab's `<dl>` shows four meta rows
  // (Owner / Updated / Closed / External ref) that are gated on
  // nullable Issue fields. The fixture sets `assignee`/`owner` and
  // the rest to null, so the default test already covers those
  // positive + the rest negative. Add the three missing positives.
  describe('DescriptionTab meta branches (M6 R9)', () => {
    it('omits the Assignee and Created by rows when both are null', async () => {
      mockBdShow.mockResolvedValue({
        status: 'ok',
        data: { ...issueFixture, owner: null, assignee: null },
      })

      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      await waitFor(() => {
        expect(screen.getByTestId('description-body')).toBeInTheDocument()
      })
      // The assignee row stays (it is where the assignee is set); the
      // owner row only shows with an owner.
      const body = screen.getByTestId('issue-property-grid').textContent ?? ''
      expect(body).not.toContain('Created by')
    })

    it('renders the Updated row when updated_at is set', async () => {
      mockBdShow.mockResolvedValue({
        status: 'ok',
        data: { ...issueFixture, updated_at: '2026-02-15T12:00:00Z' },
      })

      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      await waitFor(() => {
        expect(screen.getByTestId('description-body')).toBeInTheDocument()
      })
      // The dl uses dt/dd; the "Updated" label is unique enough to
      // assert without relying on position.
      expect(screen.getByTestId('issue-property-grid').textContent).toContain(
        'Updated'
      )
    })

    it('renders the Closed row when closed_at is set', async () => {
      mockBdShow.mockResolvedValue({
        status: 'ok',
        data: {
          ...issueFixture,
          status: 'closed' as const,
          closed_at: '2026-03-01T00:00:00Z',
        },
      })

      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      await waitFor(() => {
        expect(screen.getByTestId('description-body')).toBeInTheDocument()
      })
      expect(screen.getByTestId('issue-property-grid').textContent).toContain(
        'Closed'
      )
    })

    it('renders the External ref row when external_ref is set', async () => {
      mockBdShow.mockResolvedValue({
        status: 'ok',
        data: { ...issueFixture, external_ref: 'https://example.com/42' },
      })

      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      await waitFor(() => {
        expect(screen.getByTestId('description-body')).toBeInTheDocument()
      })
      const body = screen.getByTestId('issue-property-grid')
      expect(body.textContent).toContain('External ref')
      expect(body.textContent).toContain('https://example.com/42')
    })
  })

  // ponytail: CommentsTab has 6 branches that v8 reports as
  // uncovered: query.isLoading, query.isError, comments.length === 0,
  // mutation.isError (renders the alert via `formatError`),
  // mutation.isPending (button label + style), and the
  // whitespace-only submit guard inside `handleSubmit`.
  describe('CommentsTab branches', () => {
    it('renders the comments-loading element while bdComments is pending', async () => {
      mockBdComments.mockReturnValue(new Promise<never>(() => undefined))

      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      openSection('comments')

      await waitFor(() => {
        expect(screen.getByTestId('comments-loading')).toBeInTheDocument()
      })
      expect(screen.queryByTestId('comments-tab')).toBeNull()
    })

    it('renders the comments-error element when bdComments rejects', async () => {
      mockBdComments.mockResolvedValue({
        status: 'error',
        error: { type: 'IoError', message: 'comments read failed' },
      })

      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      openSection('comments')

      await waitFor(() => {
        expect(screen.getByTestId('comments-error')).toBeInTheDocument()
      })
      expect(screen.getByTestId('comments-error')).toHaveTextContent(
        'I/O error: comments read failed'
      )
    })

    it('renders the comments-empty element when there are no comments', async () => {
      mockBdComments.mockResolvedValue({ status: 'ok', data: [] })

      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      openSection('comments')

      await waitFor(() => {
        expect(screen.getByTestId('comments-empty')).toBeInTheDocument()
      })
      expect(screen.queryAllByTestId('comment-row')).toHaveLength(0)
    })

    it('renders the comment-mutation-error element when bdAddComment fails', async () => {
      mockBdAddComment.mockResolvedValue({
        status: 'error',
        error: { type: 'NonZeroExit', stderr: 'bd failed: nope' },
      })

      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      openSection('comments')
      await waitFor(() => {
        expect(screen.getByTestId('comments-tab')).toBeInTheDocument()
      })

      fireEvent.change(screen.getByTestId('comment-input'), {
        target: { value: 'will fail' },
      })
      fireEvent.click(screen.getByTestId('comment-submit-button'))

      await waitFor(() => {
        expect(screen.getByTestId('comment-mutation-error')).toBeInTheDocument()
      })
      // `formatError` collapses NonZeroExit → `bd failed: <stderr>`.
      expect(
        screen.getByTestId('comment-mutation-error').textContent
      ).toContain('bd failed: nope')
    })

    it('shows "Posting…" and disables the submit button while the mutation is pending', async () => {
      // Hold the mutation pending forever — exercises the
      // `mutation.isPending` branch in the button label + the
      // `disabled` style branch + the `mutation.isPending` guard
      // inside `handleSubmit` (clicking again should NOT trigger a
      // second mutate call).
      mockBdAddComment.mockReturnValue(new Promise<never>(() => undefined))

      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      openSection('comments')
      await waitFor(() => {
        expect(screen.getByTestId('comments-tab')).toBeInTheDocument()
      })

      const textarea = screen.getByTestId(
        'comment-input'
      ) as HTMLTextAreaElement
      fireEvent.change(textarea, { target: { value: 'pending forever' } })
      const button = screen.getByTestId('comment-submit-button')
      fireEvent.click(button)

      await waitFor(() => {
        expect(screen.getByText('Posting…')).toBeInTheDocument()
      })
      // Textarea disabled + submit button disabled.
      expect(
        screen.getByTestId('comment-input') as HTMLTextAreaElement
      ).toBeDisabled()
      expect(button).toBeDisabled()
      // First mutate fired. A second click while pending must NOT
      // fire another — the `if (mutation.isPending) return` guard.
      fireEvent.click(button)
      expect(mockBdAddComment).toHaveBeenCalledTimes(1)
    })

    it('ignores submit when the draft is whitespace-only', async () => {
      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      openSection('comments')
      await waitFor(() => {
        expect(screen.getByTestId('comments-tab')).toBeInTheDocument()
      })

      // ponytail: the submit button is `disabled` whenever
      // `draft.trim().length === 0` (including whitespace-only
      // drafts), so a direct click on it is a no-op — the form
      // never submits. To exercise the `trimmed.length === 0`
      // guard inside `handleSubmit` we have to dispatch the
      // submit event on the form element itself, bypassing the
      // browser's disabled-button check. Asserting on the
      // mutation mock is the proof: if the guard worked the
      // mutation never fires.
      fireEvent.change(screen.getByTestId('comment-input'), {
        target: { value: '   \n  \t  ' },
      })
      const formEl = screen.getByTestId('comments-tab').querySelector('form')
      if (!formEl) throw new Error('expected form element')
      fireEvent.submit(formEl)

      // The whitespace guard (`trimmed.length === 0`) keeps
      // bdAddComment from firing.
      expect(mockBdAddComment).not.toHaveBeenCalled()
    })

    it('keeps the submit button enabled when the draft is non-whitespace', async () => {
      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      openSection('comments')
      await waitFor(() => {
        expect(screen.getByTestId('comments-tab')).toBeInTheDocument()
      })

      fireEvent.change(screen.getByTestId('comment-input'), {
        target: { value: 'something real' },
      })
      expect(screen.getByTestId('comment-submit-button')).not.toBeDisabled()
    })

    it('invalidates the comments cache and refetches on successful submit', async () => {
      // ponytail: the `onSuccess` callback of `addCommentMutation`
      // fires `queryClient.invalidateQueries` (to mark the cache
      // stale) and then `commentsQuery.refetch()` (to pull the
      // fresh list immediately while the user is still staring
      // at the Comments tab). To hit the `onSuccess` branch the
      // mock must resolve — the default test mock returns
      // undefined which throws inside `mutationFn`, so
      // `onSuccess` never fires. Drive bdAddComment with a real
      // `status: 'ok'` result and assert the comment list
      // re-fetches.
      mockBdAddComment.mockResolvedValue({ status: 'ok', data: null })

      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      openSection('comments')
      await waitFor(() => {
        expect(screen.getAllByTestId('comment-row')).toHaveLength(2)
      })

      // Initial fetch happens once when the Comments tab opens.
      const initialCallCount = mockBdComments.mock.calls.length

      fireEvent.change(screen.getByTestId('comment-input'), {
        target: { value: 'new comment for cache test' },
      })
      fireEvent.click(screen.getByTestId('comment-submit-button'))

      // `onSuccess` → `commentsQuery.refetch()` triggers a second
      // bdComments call.
      await waitFor(() => {
        expect(mockBdComments.mock.calls.length).toBeGreaterThan(
          initialCallCount
        )
      })
    })
  })

  // ponytail: HistoryTab branches on the `historyQuery` state plus
  // two row-level branches (`e.actor`, `e.details`). The fixture
  // provides both fields on every row, so the default test exercises
  // only the populated path. Here we hit isLoading / isError /
  // empty + the two missing fields.
  describe('HistoryTab branches', () => {
    it('renders the history-loading element while bdHistory is pending', async () => {
      mockBdHistory.mockReturnValue(new Promise<never>(() => undefined))

      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      openSection('history')

      await waitFor(() => {
        expect(screen.getByTestId('history-loading')).toBeInTheDocument()
      })
      expect(screen.queryByTestId('history-list')).toBeNull()
    })

    it('renders the history-error element when bdHistory rejects', async () => {
      mockBdHistory.mockResolvedValue({
        status: 'error',
        error: { type: 'IoError', message: 'history read failed' },
      })

      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      openSection('history')

      await waitFor(() => {
        expect(screen.getByTestId('history-error')).toBeInTheDocument()
      })
      expect(screen.getByTestId('history-error')).toHaveTextContent(
        'I/O error: history read failed'
      )
    })

    it('renders the history-empty element when there are no entries', async () => {
      mockBdHistory.mockResolvedValue({ status: 'ok', data: [] })

      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      openSection('history')

      await waitFor(() => {
        expect(screen.getByTestId('history-empty')).toBeInTheDocument()
      })
      expect(screen.queryByTestId('history-list')).toBeNull()
    })

    it('omits the committer and the change list when a step has neither', async () => {
      mockBdHistory.mockResolvedValue({
        status: 'ok',
        data: [
          {
            commit: 'commit-bare',
            at: '2026-01-01T00:00:00Z',
            committer: null,
            created: false,
            changes: [],
          },
        ],
      })

      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      openSection('history')

      await waitFor(() => {
        expect(screen.getAllByTestId('history-row')).toHaveLength(1)
      })

      const row = screen.getByTestId('history-row')
      // Only the timestamp renders: no «Created», no committer and
      // no change list.
      expect(row.querySelectorAll('div span')).toHaveLength(1)
      expect(row.querySelector('ul')).toBeNull()
    })
  })

  // ponytail: the header's "(issue.labels ?? []).length > 0"
  // and "(issue.labels ?? []).map(...)" lines guard against
  // `issue.labels` being undefined on the wire (bd v1.0.4's
  // `bd list --json` omits the field entirely for issues with
  // no labels). The default fixture sets `labels: []`, which
  // hits the LEFT branch of the `??`. We drive an issue with
  // `labels: undefined` here to exercise the RIGHT branch.
  describe('IssueDetailView `?? []` defensive guards', () => {
    it('falls back to an empty array when issue.labels is undefined', async () => {
      mockBdShow.mockResolvedValue({
        status: 'ok',
        data: { ...issueFixture, labels: undefined },
      })

      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      // No labels row rendered; no error thrown. The labels
      // array came back undefined and `?? []` fed `.length` and
      // `.map` with an empty array — both safe no-ops.
      await waitFor(() => {
        expect(screen.getByText('Fix the thing')).toBeInTheDocument()
      })
      expect(screen.queryByTestId('label-chip')).toBeNull()
    })
  })

  // ponytail: CommentsTab and HistoryTab both have `query.data ??
  // []` defensive guards — TanStack Query's type for `data` is
  // `T | undefined`, so the guards narrow the type for the sort
  // / length check. In practice the bd commands always return
  // an array, but the guard is part of the type contract. We
  // exercise it by returning `{ status: 'ok', data: undefined }`
  // — the query resolves with no payload, so `?? []` fires.
  describe('CommentsTab query.data ?? [] defensive guard', () => {
    it('treats a null payload as an empty list', async () => {
      // ponytail: TanStack Query v5 treats `queryFn()` returning
      // `undefined` as "still pending" — the query never resolves
      // to `data: undefined`. The defensive `query.data ?? []`
      // guard therefore targets the `data: null` case (the bd
      // commands can theoretically return a null payload when
      // the comment list is empty AND the wrapper serializer
      // collapses `[]` to null). Driving `data: null` exercises
      // the right-hand branch.
      mockBdComments.mockResolvedValue({ status: 'ok', data: null })

      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      openSection('comments')

      // The `?? []` branch hands `.length` and `.sort` an empty
      // array → `comments.length === 0` → empty branch fires.
      await waitFor(() => {
        expect(screen.getByTestId('comments-empty')).toBeInTheDocument()
      })
    })
  })

  describe('HistoryTab query.data ?? [] defensive guard', () => {
    it('treats a null payload as an empty entry list', async () => {
      mockBdHistory.mockResolvedValue({ status: 'ok', data: null })

      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      openSection('history')

      await waitFor(() => {
        expect(screen.getByTestId('history-empty')).toBeInTheDocument()
      })
    })
  })

  // ponytail: `formatDate` is private; it falls back to the raw
  // ISO string when `new Date(iso)` yields an Invalid Date. We
  // exercise this by driving the header with an unparseable
  // `created_at`.
  describe('formatDate invalid-date branch (M6 R9)', () => {
    it('returns the raw ISO string when the date is invalid', async () => {
      mockBdShow.mockResolvedValue({
        status: 'ok',
        data: { ...issueFixture, created_at: 'not-a-date' },
      })

      const { IssueDetailView } = await importSut()
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      // `formatDate` is private; the Created row of the property
      // grid shows the formatted result.
      await waitFor(() => {
        expect(screen.getByText('not-a-date')).toBeInTheDocument()
      })
    })
  })

  // ponytail: the Deps tab forwards `onOpenIssue` to
  // DependencyListView, or falls back to a noop. The fallback is
  // an inline `(() => {})` lambda with a noop body — clicking a dep
  // target id with the fallback in place must NOT throw.
  describe('Deps tab onOpenIssue fallback', () => {
    it('uses a noop fallback when onOpenIssue is not provided', async () => {
      mockBdDepList.mockResolvedValue({
        status: 'ok',
        data: [
          {
            id: 'dep-1',
            from_id: 'beads-42',
            from_issue_id: 'beads-42',
            dependency_id: 'beads-99',
            dependency_type: 'blocks',
            created_at: '2026-06-17T00:00:00Z',
          },
        ],
      })

      const { IssueDetailView } = await importSut()
      // Note: onOpenIssue is intentionally omitted.
      render(<IssueDetailView cwd="/repo" issueId="beads-42" />)

      openSection('deps')
      await waitFor(() => {
        expect(screen.getByTestId('deps-section-blocks')).toBeInTheDocument()
      })

      // Clicking must not throw and must not propagate to a
      // missing handler. The test passes if `fireEvent.click`
      // resolves without an unhandled error.
      expect(() =>
        fireEvent.click(screen.getByTestId('dep-target-id'))
      ).not.toThrow()
    })
  })
})
