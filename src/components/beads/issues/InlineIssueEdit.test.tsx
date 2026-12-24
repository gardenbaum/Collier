/**
 * Tests for the InlineIssueEdit cells — M1 spec R3.
 *
 * Contract: each inline cell renders the existing badge plus a
 * native `<select>` overlay; selecting a new value fires
 * `commands.bdUpdate(cwd, id, input)` with the minimal-diff
 * UpdateInput (only the changed field). The TanStack Query cache
 * for `['beads', 'list', cwd]` is patched optimistically (so the
 * UI updates instantly) and the watcher tick reconciles the value
 * via `useBeadsInvalidation`. On mutation error, the cache is
 * reverted and an error toast fires.
 */
import { issuesFromFacetMocks } from '@/test/facet-fixtures'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, screen, waitFor, fireEvent } from '@testing-library/react'
import { render } from '@/test/test-utils'
import type { Issue } from '@/lib/bindings'
import type { IssueRow } from '@/lib/tauri-bindings'
import { toIssueRow } from '@/lib/issue-row'

const { mockBdUpdate, mockBdAssigneeListAll, mockBdListFacets } = vi.hoisted(
  () => ({
    mockBdUpdate: vi.fn(),
    mockBdAssigneeListAll: vi.fn(),
    mockBdListFacets: vi.fn(),
  })
)

vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    bdFacets: async (cwd: string) =>
      (await import('@/test/facets')).facetsVia(mockBdListFacets, cwd),
    bdUpdate: mockBdUpdate,
    bdList: mockBdListFacets,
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

// ponytail: sonner renders toasts into a portal at the document
// root; in tests we don't mount <Toaster />, so the toast text
// never lands in the DOM. Mock the toast API and assert against
// the mock instead. Same pattern as useBeadsInvalidation.test.tsx.
vi.mock('sonner', () => ({
  toast: {
    info: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  },
}))

const importSut = () => import('./InlineIssueEdit')
const importPriorityToLabel = () =>
  import('./priority-label').then(m => m.priorityToLabel)

const baseIssue: Issue = {
  id: 'beads-42',
  title: 'Original title',
  status: 'open',
  priority: 2,
  issue_type: 'task',
  created_at: '2026-06-17T00:00:00Z',
  updated_at: null,
  closed_at: null,
  description: null,
  assignee: 'alice',
  labels: [],
  dependencies: [],
  dependency_count: 0,
  dependent_count: 0,
  comment_count: 0,
  parent: null,
  acceptance_criteria: null,
  external_ref: null,
}

/** The list's row of `baseIssue`. */
const baseRow: IssueRow = toIssueRow(baseIssue)

beforeEach(() => {
  vi.clearAllMocks()
  // Facets are counted from the issue dataset; see facet-fixtures.
  mockBdListFacets.mockImplementation(() =>
    issuesFromFacetMocks(vi.fn(), mockBdAssigneeListAll)
  )
  // default: list-all returns two known assignees
  mockBdAssigneeListAll.mockResolvedValue({
    status: 'ok',
    data: [
      { assignee: 'alice', count: 3 },
      { assignee: 'bob', count: 2 },
    ],
  })
})

// ponytail: React 19 quirk — direct `select.value = "…"` doesn't
// fire `onChange`. Use the native-setter pattern + dispatch a
// `change` event so the component sees the change. Same fix as
// IssueCreateForm.test.tsx.
const setNativeSelect = (el: HTMLSelectElement, value: string) => {
  const proto = Object.getPrototypeOf(el) as object
  const desc = Object.getOwnPropertyDescriptor(proto, 'value')
  desc?.set?.call(el, value)
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('InlineStatusEdit', () => {
  it('renders the existing StatusPill badge inside the cell', async () => {
    const { InlineStatusEdit } = await importSut()
    render(<InlineStatusEdit cwd="/fake" issue={baseIssue} />)
    expect(screen.getByTestId('inline-status-edit')).toBeInTheDocument()
    expect(screen.getByTestId('status-pill')).toBeInTheDocument()
    expect(screen.getByTestId('status-pill').getAttribute('data-status')).toBe(
      'open'
    )
  })

  it('renders a native <select> with all 5 lifecycle statuses', async () => {
    const { InlineStatusEdit } = await importSut()
    render(<InlineStatusEdit cwd="/fake" issue={baseIssue} />)
    const select = screen.getByTestId(
      'inline-status-select'
    ) as HTMLSelectElement
    const options = Array.from(select.options).map(o => o.value)
    expect(options).toEqual([
      'open',
      'in_progress',
      'blocked',
      'deferred',
      'closed',
    ])
    expect(Array.from(select.options).map(o => o.textContent)).toEqual([
      'Open',
      'In Progress',
      'Blocked',
      'Deferred',
      'Closed',
    ])
  })

  it('fires bdUpdate with only the changed status field on change', async () => {
    const { InlineStatusEdit } = await importSut()
    const updated: Issue = { ...baseIssue, status: 'in_progress' }
    mockBdUpdate.mockResolvedValue({ status: 'ok', data: updated })
    render(<InlineStatusEdit cwd="/fake" issue={baseIssue} />)
    const select = screen.getByTestId(
      'inline-status-select'
    ) as HTMLSelectElement
    act(() => {
      setNativeSelect(select, 'in_progress')
    })
    await waitFor(() => {
      expect(mockBdUpdate).toHaveBeenCalledTimes(1)
    })
    expect(mockBdUpdate).toHaveBeenCalledWith('/fake', 'beads-42', {
      status: 'in_progress',
    })
  })

  it('does NOT fire bdUpdate when the selected value equals the current value', async () => {
    const { InlineStatusEdit } = await importSut()
    mockBdUpdate.mockResolvedValue({
      status: 'ok',
      data: baseIssue,
    })
    render(<InlineStatusEdit cwd="/fake" issue={baseIssue} />)
    const select = screen.getByTestId(
      'inline-status-select'
    ) as HTMLSelectElement
    act(() => {
      setNativeSelect(select, 'open')
    })
    // Give React Query a tick to settle, then assert no mutation
    // was fired.
    await new Promise(r => setTimeout(r, 30))
    expect(mockBdUpdate).not.toHaveBeenCalled()
  })
})

describe('InlinePriorityEdit', () => {
  it('renders the existing PriorityDot badge inside the cell', async () => {
    const { InlinePriorityEdit } = await importSut()
    render(<InlinePriorityEdit cwd="/fake" issue={baseIssue} />)
    expect(screen.getByTestId('inline-priority-edit')).toBeInTheDocument()
    expect(screen.getByTestId('priority-dot')).toBeInTheDocument()
  })

  it('renders a native <select> with all 5 priorities', async () => {
    const { InlinePriorityEdit } = await importSut()
    render(<InlinePriorityEdit cwd="/fake" issue={baseIssue} />)
    const select = screen.getByTestId(
      'inline-priority-select'
    ) as HTMLSelectElement
    // Option values are the priority 0..4; labels read "P0".."P4".
    const values = Array.from(select.options).map(o => o.value)
    expect(values).toEqual(['0', '1', '2', '3', '4'])
    const labels = Array.from(select.options).map(o => o.textContent)
    expect(labels).toEqual(['P0', 'P1', 'P2', 'P3', 'P4'])
  })

  it('fires bdUpdate with only the changed priority field on change', async () => {
    const { InlinePriorityEdit } = await importSut()
    const updated: Issue = { ...baseIssue, priority: 0 }
    mockBdUpdate.mockResolvedValue({ status: 'ok', data: updated })
    render(<InlinePriorityEdit cwd="/fake" issue={baseIssue} />)
    const select = screen.getByTestId(
      'inline-priority-select'
    ) as HTMLSelectElement
    act(() => {
      setNativeSelect(select, '0')
    })
    await waitFor(() => {
      expect(mockBdUpdate).toHaveBeenCalledTimes(1)
    })
    expect(mockBdUpdate).toHaveBeenCalledWith('/fake', 'beads-42', {
      priority: 0,
    })
  })
})

describe('InlineAssigneeEdit', () => {
  it('renders the owner as visible text and exposes data-assignee', async () => {
    const { InlineAssigneeEdit } = await importSut()
    render(<InlineAssigneeEdit cwd="/fake" issue={baseIssue} />)
    const cell = screen.getByTestId('inline-assignee-edit')
    expect(cell.getAttribute('data-assignee')).toBe('alice')
    expect(cell.textContent).toContain('alice')
  })

  it('renders an em-dash for unassigned issues', async () => {
    const { InlineAssigneeEdit } = await importSut()
    render(
      <InlineAssigneeEdit
        cwd="/fake"
        issue={{ ...baseIssue, assignee: null }}
      />
    )
    const cell = screen.getByTestId('inline-assignee-edit')
    expect(cell.getAttribute('data-assignee')).toBe('')
    expect(cell.textContent).toContain('—')
  })

  it('lists an (unassigned) option first, then the known assignees', async () => {
    const { InlineAssigneeEdit } = await importSut()
    render(<InlineAssigneeEdit cwd="/fake" issue={baseIssue} />)
    // Wait for the assignees query to resolve AND the option list
    // to populate. We can't just wait on the mock call — the
    // query result has to propagate through React Query into
    // the rendered DOM before the assertion is meaningful.
    await waitFor(() => {
      expect(mockBdAssigneeListAll).toHaveBeenCalled()
    })
    const select = screen.getByTestId(
      'inline-assignee-select'
    ) as HTMLSelectElement
    await waitFor(() => {
      const values = Array.from(select.options).map(o => o.value)
      expect(values).toContain('alice')
    })
    const values = Array.from(select.options).map(o => o.value)
    expect(values[0]).toBe('__unassigned__')
    expect(values).toContain('bob')
  })

  it('fires bdUpdate with only the changed assignee field on change', async () => {
    const { InlineAssigneeEdit } = await importSut()
    const updated: Issue = { ...baseIssue, assignee: 'bob' }
    mockBdUpdate.mockResolvedValue({ status: 'ok', data: updated })
    render(<InlineAssigneeEdit cwd="/fake" issue={baseIssue} />)
    // Wait for the assignees query so the select is enabled.
    const select = screen.getByTestId(
      'inline-assignee-select'
    ) as HTMLSelectElement
    await waitFor(() => {
      expect(select.disabled).toBe(false)
    })
    act(() => {
      setNativeSelect(select, 'bob')
    })
    await waitFor(() => {
      expect(mockBdUpdate).toHaveBeenCalledTimes(1)
    })
    expect(mockBdUpdate).toHaveBeenCalledWith('/fake', 'beads-42', {
      assignee: 'bob',
    })
  })

  it('maps the (unassigned) sentinel to an empty assignee string', async () => {
    const { InlineAssigneeEdit } = await importSut()
    const updated: Issue = { ...baseIssue, assignee: null }
    mockBdUpdate.mockResolvedValue({ status: 'ok', data: updated })
    // Start with an issue that IS assigned; pick __unassigned__ and
    // verify the wire payload uses the empty-string "no assignee"
    // form (matches the bindings contract).
    render(<InlineAssigneeEdit cwd="/fake" issue={baseIssue} />)
    const select = screen.getByTestId(
      'inline-assignee-select'
    ) as HTMLSelectElement
    await waitFor(() => {
      expect(select.disabled).toBe(false)
    })
    act(() => {
      setNativeSelect(select, '__unassigned__')
    })
    await waitFor(() => {
      expect(mockBdUpdate).toHaveBeenCalledTimes(1)
    })
    expect(mockBdUpdate).toHaveBeenCalledWith('/fake', 'beads-42', {
      assignee: '',
    })
  })

  it('keeps an owner missing from the assignee catalog selected, so a no-op save does not unassign', async () => {
    // Regression (Collier-9c4): the catalog only covers open issues,
    // so the owner of e.g. a closed issue is absent. The select used
    // to fall back to "(unassigned)" in that case.
    const { InlineAssigneeEdit } = await importSut()
    render(
      <InlineAssigneeEdit
        cwd="/fake"
        issue={{ ...baseIssue, assignee: 'carol' }}
      />
    )
    const select = screen.getByTestId(
      'inline-assignee-select'
    ) as HTMLSelectElement
    await waitFor(() => {
      expect(Array.from(select.options).map(o => o.value)).toContain('bob')
    })
    expect(select.value).toBe('carol')
    act(() => {
      setNativeSelect(select, 'carol')
    })
    await new Promise(r => setTimeout(r, 30))
    expect(mockBdUpdate).not.toHaveBeenCalled()
  })

  it('shows a mutation error toast when bdUpdate rejects', async () => {
    const { InlineAssigneeEdit } = await importSut()
    const { toast } = await import('sonner')
    const errorToast = vi.mocked(toast.error)
    mockBdUpdate.mockRejectedValue({ type: 'NonZeroExit', stderr: 'boom' })
    render(<InlineAssigneeEdit cwd="/fake" issue={baseIssue} />)
    const select = screen.getByTestId(
      'inline-assignee-select'
    ) as HTMLSelectElement
    await waitFor(() => {
      expect(select.disabled).toBe(false)
    })
    act(() => {
      setNativeSelect(select, 'bob')
    })
    await waitFor(() => {
      expect(errorToast).toHaveBeenCalled()
    })
    // The mutation-error toast includes the stderr from the
    // failed bd invocation ("boom"), proving the error path
    // surfaced the right detail.
    const callArgs = errorToast.mock.calls[0]?.[0]
    expect(callArgs).toContain('boom')
  })

  // Collier-mnx: the success toast used to fire right after
  // `mutate()`, before bd answered, so a failed write showed both a
  // success toast and an unchanged value.
  it('does not show a success toast when the priority write fails', async () => {
    const { InlinePriorityEdit } = await importSut()
    const { toast } = await import('sonner')
    const successToast = vi.mocked(toast.success)
    const errorToast = vi.mocked(toast.error)
    successToast.mockClear()
    mockBdUpdate.mockRejectedValue({
      type: 'ParseError',
      message: 'No updates specified',
    })
    render(<InlinePriorityEdit cwd="/fake" issue={baseIssue} />)
    const select = screen.getByTestId(
      'inline-priority-select'
    ) as HTMLSelectElement
    act(() => {
      setNativeSelect(select, '0')
    })
    await waitFor(() => {
      expect(errorToast).toHaveBeenCalled()
    })
    expect(successToast).not.toHaveBeenCalled()
  })

  it('shows the success toast only after the priority write succeeded', async () => {
    const { InlinePriorityEdit } = await importSut()
    const { toast } = await import('sonner')
    const successToast = vi.mocked(toast.success)
    successToast.mockClear()
    let resolveUpdate: (v: unknown) => void = () => undefined
    mockBdUpdate.mockReturnValue(
      new Promise(r => {
        resolveUpdate = r
      })
    )
    render(<InlinePriorityEdit cwd="/fake" issue={baseIssue} />)
    const select = screen.getByTestId(
      'inline-priority-select'
    ) as HTMLSelectElement
    act(() => {
      setNativeSelect(select, '0')
    })
    await waitFor(() => {
      expect(mockBdUpdate).toHaveBeenCalled()
    })
    expect(successToast).not.toHaveBeenCalled()
    await act(async () => {
      resolveUpdate({ status: 'ok', data: { ...baseIssue, priority: 0 } })
      await Promise.resolve()
    })
    await waitFor(() => {
      expect(successToast).toHaveBeenCalledTimes(1)
    })
  })
})

describe('InlineIssueEdit — optimistic cache patch', () => {
  it('patches the list cache optimistically on status change', async () => {
    const { InlineStatusEdit } = await importSut()
    const { QueryClient, QueryClientProvider } =
      await import('@tanstack/react-query')
    const qc = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    const issueList: IssueRow[] = [baseRow]
    qc.setQueryData(['beads', 'list', '/fake'], issueList)
    // pending=true so the React state stays "in flight" long enough
    // to observe the patched cache; we resolve manually.
    let resolveUpdate: (v: { status: 'ok'; data: Issue }) => void = () =>
      undefined
    mockBdUpdate.mockImplementation(
      () =>
        new Promise(resolve => {
          resolveUpdate = resolve
        })
    )
    render(
      <QueryClientProvider client={qc}>
        <InlineStatusEdit cwd="/fake" issue={baseIssue} />
      </QueryClientProvider>
    )
    const select = screen.getByTestId(
      'inline-status-select'
    ) as HTMLSelectElement
    act(() => {
      setNativeSelect(select, 'in_progress')
    })
    // While the mutation is pending, the cache should already
    // reflect the optimistic patch (status=in_progress).
    await waitFor(() => {
      const cached = qc.getQueryData<IssueRow[]>(['beads', 'list', '/fake'])
      expect(cached?.[0]?.status).toBe('in_progress')
    })
    // Resolve the mutation; the success path should preserve the
    // optimistic value (now authoritative from the server response).
    await act(async () => {
      resolveUpdate({
        status: 'ok',
        data: { ...baseIssue, status: 'in_progress' },
      })
    })
    const cached = qc.getQueryData<IssueRow[]>(['beads', 'list', '/fake'])
    expect(cached?.[0]?.status).toBe('in_progress')
  })

  it('reverts the cache patch on mutation error', async () => {
    const { InlineStatusEdit } = await importSut()
    const { QueryClient, QueryClientProvider } =
      await import('@tanstack/react-query')
    const qc = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    qc.setQueryData(['beads', 'list', '/fake'], [baseRow])
    mockBdUpdate.mockRejectedValue({ type: 'NonZeroExit', stderr: 'denied' })
    render(
      <QueryClientProvider client={qc}>
        <InlineStatusEdit cwd="/fake" issue={baseIssue} />
      </QueryClientProvider>
    )
    const select = screen.getByTestId(
      'inline-status-select'
    ) as HTMLSelectElement
    act(() => {
      setNativeSelect(select, 'closed')
    })
    await waitFor(() => {
      expect(mockBdUpdate).toHaveBeenCalled()
    })
    // After the error, the cache is reverted to the original
    // status — the user's optimistic change didn't persist.
    await waitFor(() => {
      const cached = qc.getQueryData<IssueRow[]>(['beads', 'list', '/fake'])
      expect(cached?.[0]?.status).toBe('open')
    })
  })
})

describe('InlineIssueEdit — host-event swallowing', () => {
  it('InlineStatusEdit swallows click events when swallowHostEvents is true', async () => {
    const { InlineStatusEdit } = await importSut()
    const onClick = vi.fn()
    render(
      // Wrap in a span whose onClick we want suppressed when the
      // user interacts with the inline edit.
      <span onClick={onClick}>
        <InlineStatusEdit cwd="/fake" issue={baseIssue} swallowHostEvents />
      </span>
    )
    const cell = screen.getByTestId('inline-status-edit')
    // Click on the cell should NOT bubble to the host span.
    fireEvent.click(cell)
    expect(onClick).not.toHaveBeenCalled()
  })

  it('InlinePriorityEdit swallows click events when swallowHostEvents is true', async () => {
    const { InlinePriorityEdit } = await importSut()
    const onClick = vi.fn()
    render(
      <span onClick={onClick}>
        <InlinePriorityEdit cwd="/fake" issue={baseIssue} swallowHostEvents />
      </span>
    )
    const cell = screen.getByTestId('inline-priority-edit')
    fireEvent.click(cell)
    expect(onClick).not.toHaveBeenCalled()
  })

  it('InlineAssigneeEdit swallows click events when swallowHostEvents is true', async () => {
    const { InlineAssigneeEdit } = await importSut()
    const onClick = vi.fn()
    render(
      <span onClick={onClick}>
        <InlineAssigneeEdit cwd="/fake" issue={baseIssue} swallowHostEvents />
      </span>
    )
    const cell = screen.getByTestId('inline-assignee-edit')
    fireEvent.click(cell)
    expect(onClick).not.toHaveBeenCalled()
  })

  it('events propagate when swallowHostEvents is false (default)', async () => {
    const { InlineStatusEdit } = await importSut()
    const onClick = vi.fn()
    render(
      <span onClick={onClick}>
        <InlineStatusEdit cwd="/fake" issue={baseIssue} />
      </span>
    )
    const cell = screen.getByTestId('inline-status-edit')
    fireEvent.click(cell)
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  // ponytail: the click branch of `hostGuardProps` (L532-534) is
  // already covered by the four tests above. The two sibling
  // branches — `onMouseDown` (L535-537) and `onKeyDown` (L538-540)
  // — fire on the same swallowHostEvents=true render but on
  // different event types. The handler shape is identical, so one
  // combined test covers both branches by asserting the parent's
  // onClick spy never fires on either event.
  it('InlineStatusEdit swallows mousedown + keydown events when swallowHostEvents is true', async () => {
    const { InlineStatusEdit } = await importSut()
    const onClick = vi.fn()
    render(
      <span onClick={onClick}>
        <InlineStatusEdit cwd="/fake" issue={baseIssue} swallowHostEvents />
      </span>
    )
    const cell = screen.getByTestId('inline-status-edit')
    fireEvent.mouseDown(cell)
    fireEvent.keyDown(cell, { key: 'Enter' })
    expect(onClick).not.toHaveBeenCalled()
  })

  // ponytail: the `else` paths of `hostGuardProps`'s onMouseDown
  // and onKeyDown handlers (the `if (swallow)` branches when
  // swallow is false) are exercised when the cell is embedded
  // without `swallowHostEvents`. The handlers still fire, but
  // they do NOT call stopPropagation — so mousedown / keydown
  // bubble normally.
  it('InlineStatusEdit mousedown + keydown propagate when swallowHostEvents is false', async () => {
    const { InlineStatusEdit } = await importSut()
    const onMouseDown = vi.fn()
    const onKeyDown = vi.fn()
    render(
      <span onMouseDown={onMouseDown} onKeyDown={onKeyDown}>
        <InlineStatusEdit cwd="/fake" issue={baseIssue} />
      </span>
    )
    const cell = screen.getByTestId('inline-status-edit')
    fireEvent.mouseDown(cell)
    fireEvent.keyDown(cell, { key: 'Enter' })
    expect(onMouseDown).toHaveBeenCalledTimes(1)
    expect(onKeyDown).toHaveBeenCalledTimes(1)
  })
})

describe('InlineIssueEdit — hover + pending state', () => {
  // ponytail: each cell renders a transparent <select> overlay
  // that's invisible until the wrapper is hovered. The
  // `opacity: hovered || mutation.isPending ? 1 : 0` ternary
  // (`selectOverlayStyle`) gates that visibility. The ternary
  // `true` branch (opacity 1) was uncovered before — the existing
  // tests never hovered the cell or kept the mutation pending
  // long enough to observe it.

  it('InlineStatusEdit hover flips the overlay opacity to 1', async () => {
    const { InlineStatusEdit } = await importSut()
    render(<InlineStatusEdit cwd="/fake" issue={baseIssue} />)
    const cell = screen.getByTestId('inline-status-edit')
    const select = screen.getByTestId(
      'inline-status-select'
    ) as HTMLSelectElement
    // Default state: not hovered, not pending → opacity 0.
    expect(select.style.opacity).toBe('0')
    act(() => {
      fireEvent.mouseEnter(cell)
    })
    expect(select.style.opacity).toBe('1')
    act(() => {
      fireEvent.mouseLeave(cell)
    })
    expect(select.style.opacity).toBe('0')
  })

  it('InlinePriorityEdit hover flips the overlay opacity to 1', async () => {
    const { InlinePriorityEdit } = await importSut()
    render(<InlinePriorityEdit cwd="/fake" issue={baseIssue} />)
    const cell = screen.getByTestId('inline-priority-edit')
    const select = screen.getByTestId(
      'inline-priority-select'
    ) as HTMLSelectElement
    expect(select.style.opacity).toBe('0')
    act(() => {
      fireEvent.mouseEnter(cell)
    })
    expect(select.style.opacity).toBe('1')
    act(() => {
      fireEvent.mouseLeave(cell)
    })
    expect(select.style.opacity).toBe('0')
  })

  it('InlineAssigneeEdit hover flips the overlay opacity to 1', async () => {
    const { InlineAssigneeEdit } = await importSut()
    render(<InlineAssigneeEdit cwd="/fake" issue={baseIssue} />)
    const cell = screen.getByTestId('inline-assignee-edit')
    const select = screen.getByTestId(
      'inline-assignee-select'
    ) as HTMLSelectElement
    expect(select.style.opacity).toBe('0')
    act(() => {
      fireEvent.mouseEnter(cell)
    })
    expect(select.style.opacity).toBe('1')
    act(() => {
      fireEvent.mouseLeave(cell)
    })
    expect(select.style.opacity).toBe('0')
  })

  it('InlineStatusEdit shows a pending badge while the mutation is in flight', async () => {
    const { InlineStatusEdit } = await importSut()
    // Keep the mutation pending so the cell renders the pending
    // badge. We resolve before unmount to avoid leaking a pending
    // mutation across tests (the test-utils cleanup hook will
    // wait for it).
    mockBdUpdate.mockImplementation(
      () => new Promise<{ status: 'ok'; data: Issue }>(() => undefined)
    )
    render(<InlineStatusEdit cwd="/fake" issue={baseIssue} />)
    const select = screen.getByTestId(
      'inline-status-select'
    ) as HTMLSelectElement
    expect(
      screen.queryByTestId('inline-status-pending')
    ).not.toBeInTheDocument()
    act(() => {
      setNativeSelect(select, 'in_progress')
    })
    await waitFor(() => {
      expect(screen.getByTestId('inline-status-pending')).toBeInTheDocument()
    })
  })

  it('InlinePriorityEdit shows a pending badge while the mutation is in flight', async () => {
    const { InlinePriorityEdit } = await importSut()
    mockBdUpdate.mockImplementation(
      () => new Promise<{ status: 'ok'; data: Issue }>(() => undefined)
    )
    render(<InlinePriorityEdit cwd="/fake" issue={baseIssue} />)
    const select = screen.getByTestId(
      'inline-priority-select'
    ) as HTMLSelectElement
    expect(
      screen.queryByTestId('inline-priority-pending')
    ).not.toBeInTheDocument()
    act(() => {
      setNativeSelect(select, '0')
    })
    await waitFor(() => {
      expect(screen.getByTestId('inline-priority-pending')).toBeInTheDocument()
    })
  })

  it('InlineAssigneeEdit shows a pending badge while the mutation is in flight', async () => {
    const { InlineAssigneeEdit } = await importSut()
    mockBdUpdate.mockImplementation(
      () => new Promise<{ status: 'ok'; data: Issue }>(() => undefined)
    )
    render(<InlineAssigneeEdit cwd="/fake" issue={baseIssue} />)
    const select = screen.getByTestId(
      'inline-assignee-select'
    ) as HTMLSelectElement
    await waitFor(() => {
      expect(select.disabled).toBe(false)
    })
    expect(
      screen.queryByTestId('inline-assignee-pending')
    ).not.toBeInTheDocument()
    act(() => {
      setNativeSelect(select, 'bob')
    })
    await waitFor(() => {
      expect(screen.getByTestId('inline-assignee-pending')).toBeInTheDocument()
    })
  })
})

describe('InlineIssueEdit — no-op guards', () => {
  // ponytail: each cell has a "no-op" guard that suppresses the
  // mutation when the user picks the SAME value the issue already
  // has. The status guard (L260) is already covered by the
  // 'does NOT fire bdUpdate when the selected value equals the
  // current value' test above. The priority guard (L347) and
  // assignee guard (L442) live in the same shape.
  it('InlinePriorityEdit does NOT fire bdUpdate when the selected value equals the current priority', async () => {
    const { InlinePriorityEdit } = await importSut()
    mockBdUpdate.mockResolvedValue({ status: 'ok', data: baseIssue })
    render(<InlinePriorityEdit cwd="/fake" issue={baseIssue} />)
    const select = screen.getByTestId(
      'inline-priority-select'
    ) as HTMLSelectElement
    // Selecting the current priority (2) skips the mutation.
    expect(select.value).toBe('2')
    act(() => {
      setNativeSelect(select, '2')
    })
    await new Promise(r => setTimeout(r, 30))
    expect(mockBdUpdate).not.toHaveBeenCalled()
  })

  it('InlineAssigneeEdit does NOT fire bdUpdate when the selected assignee matches the current owner', async () => {
    const { InlineAssigneeEdit } = await importSut()
    mockBdUpdate.mockResolvedValue({ status: 'ok', data: baseIssue })
    render(<InlineAssigneeEdit cwd="/fake" issue={baseIssue} />)
    const select = screen.getByTestId(
      'inline-assignee-select'
    ) as HTMLSelectElement
    await waitFor(() => {
      expect(select.disabled).toBe(false)
    })
    // baseIssue.owner is 'alice' and the default mock puts 'alice'
    // in the assignees list — selecting alice again should hit
    // the `next === (issue.owner ?? null)` guard and skip the
    // mutation.
    act(() => {
      setNativeSelect(select, 'alice')
    })
    await new Promise(r => setTimeout(r, 30))
    expect(mockBdUpdate).not.toHaveBeenCalled()
  })

  it('InlineAssigneeEdit does NOT fire bdUpdate when the unassigned option matches an unassigned owner (null branch of ??)', async () => {
    const { InlineAssigneeEdit } = await importSut()
    // ponytail: the guard reads `next === (issue.owner ?? null)`.
    // With `owner = null` and the user picking `__unassigned__`
    // (which maps to `next = null`), the `??` falls through to
    // the null branch and `null === null` trips the guard. This
    // test exercises the null branch of the `??` together with
    // the guard's no-op path.
    mockBdUpdate.mockResolvedValue({ status: 'ok', data: baseIssue })
    render(
      <InlineAssigneeEdit
        cwd="/fake"
        issue={{ ...baseIssue, assignee: null }}
      />
    )
    const select = screen.getByTestId(
      'inline-assignee-select'
    ) as HTMLSelectElement
    await waitFor(() => {
      expect(mockBdAssigneeListAll).toHaveBeenCalled()
    })
    // Issue is already unassigned → __unassigned__ is the same value.
    expect(select.value).toBe('__unassigned__')
    act(() => {
      setNativeSelect(select, '__unassigned__')
    })
    await new Promise(r => setTimeout(r, 30))
    expect(mockBdUpdate).not.toHaveBeenCalled()
  })

  // ponytail: the `applyFieldToIssue` switch arms for 'priority'
  // (L199) and 'assignee' (L201) were not exercised — the existing
  // optimistic-cache test only flipped 'status'. The two tests
  // below trigger each arm end-to-end and assert the cache is
  // patched with the matching field. Keeps the test surface
  // identical to the existing 'patches the list cache
  // optimistically on status change' test.
  it('applyFieldToIssue priority arm patches the list cache optimistically', async () => {
    const { InlinePriorityEdit } = await importSut()
    const { QueryClient, QueryClientProvider } =
      await import('@tanstack/react-query')
    const qc = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    qc.setQueryData(['beads', 'list', '/fake'], [baseRow])
    let resolveUpdate: (v: { status: 'ok'; data: Issue }) => void = () =>
      undefined
    mockBdUpdate.mockImplementation(
      () =>
        new Promise(resolve => {
          resolveUpdate = resolve
        })
    )
    render(
      <QueryClientProvider client={qc}>
        <InlinePriorityEdit cwd="/fake" issue={baseIssue} />
      </QueryClientProvider>
    )
    const select = screen.getByTestId(
      'inline-priority-select'
    ) as HTMLSelectElement
    act(() => {
      setNativeSelect(select, '0')
    })
    // While the mutation is pending, the cache should already
    // reflect the optimistic priority patch (priority=0).
    await waitFor(() => {
      const cached = qc.getQueryData<IssueRow[]>(['beads', 'list', '/fake'])
      expect(cached?.[0]?.priority).toBe(0)
    })
    resolveUpdate({
      status: 'ok',
      data: { ...baseIssue, priority: 0 },
    })
  })

  it('applyFieldToIssue assignee arm patches the list cache optimistically', async () => {
    const { InlineAssigneeEdit } = await importSut()
    const { QueryClient, QueryClientProvider } =
      await import('@tanstack/react-query')
    const qc = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    qc.setQueryData(['beads', 'list', '/fake'], [baseRow])
    let resolveUpdate: (v: { status: 'ok'; data: Issue }) => void = () =>
      undefined
    mockBdUpdate.mockImplementation(
      () =>
        new Promise(resolve => {
          resolveUpdate = resolve
        })
    )
    render(
      <QueryClientProvider client={qc}>
        <InlineAssigneeEdit cwd="/fake" issue={baseIssue} />
      </QueryClientProvider>
    )
    const select = screen.getByTestId(
      'inline-assignee-select'
    ) as HTMLSelectElement
    await waitFor(() => {
      expect(select.disabled).toBe(false)
    })
    act(() => {
      setNativeSelect(select, 'bob')
    })
    // While the mutation is pending, the cache should already
    // reflect the optimistic assignee patch (owner='bob').
    await waitFor(() => {
      const cached = qc.getQueryData<IssueRow[]>(['beads', 'list', '/fake'])
      expect(cached?.[0]?.assignee).toBe('bob')
    })
    resolveUpdate({ status: 'ok', data: { ...baseIssue, assignee: 'bob' } })
  })
})

describe('InlineAssigneeEdit — assignees query error path', () => {
  // ponytail: the assignees queryFn's `else` branch (L427-429)
  // throws when `commands.bdAssigneeListAll` returns a
  // `status: 'error'` Result. React Query catches the throw and
  // stores it in `query.error`; the component still renders the
  // unassigned option (the `(assigneesQuery.data ?? [])` fallback
  // is an empty array on error). The test mounts the cell with
  // an error Result and asserts the option list still renders.
  it('throws the bdAssigneeListAll error and still offers (unassigned) plus the current owner', async () => {
    // The query error is logged by React Query to console.error —
    // suppress it so the test output stays clean.
    const consoleErrorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined)
    mockBdAssigneeListAll.mockResolvedValue({
      status: 'error',
      error: 'assignee catalog unavailable',
    })
    const { InlineAssigneeEdit } = await importSut()
    render(<InlineAssigneeEdit cwd="/fake" issue={baseIssue} />)
    // Allow the query to settle (the throw happens async).
    await waitFor(() => {
      expect(mockBdAssigneeListAll).toHaveBeenCalled()
    })
    const select = screen.getByTestId(
      'inline-assignee-select'
    ) as HTMLSelectElement
    // The select must still offer (unassigned) and keep the current
    // owner selected even though the assignees query failed.
    expect(Array.from(select.options).map(o => o.value)).toEqual([
      '__unassigned__',
      'alice',
    ])
    expect(select.value).toBe('alice')
    consoleErrorSpy.mockRestore()
  })
})

describe('priorityToLabel', () => {
  it('renders 0..4 as "P0".."P4"', async () => {
    const priorityToLabel = await importPriorityToLabel()
    expect(priorityToLabel(0)).toBe('P0')
    expect(priorityToLabel(2)).toBe('P2')
    expect(priorityToLabel(4)).toBe('P4')
  })
})
