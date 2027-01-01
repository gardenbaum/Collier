/**
 * Tests for GatesView — M6 R-Gates-UI: surface `bd gate list` in
 * the GUI as a read-only list.
 *
 * Contract:
 *   - Queries `commands.bdGateList(cwd, includeClosed)` and renders
 *     one row per GateEntry.
 *   - Each row carries `data-gate-id`, `data-gate-status`, and
 *     `data-gate-closed` so QA selectors can assert on the gate
 *     identity and lifecycle state.
 *   - Clicking a row calls `onOpenIssue(issue.id)` so the detail
 *     drawer opens for the gate.
 *   - The "Show closed" toggle flips `includeClosed` and re-runs
 *     the query with the new value (the same `bdGateList` mock is
 *     invoked twice with `true` then `false` or vice versa).
 *   - Empty / loading / error states are mutually exclusive.
 *
 * The view reuses the canonical Issue shape from the bindings —
 * each fixture row mirrors the bd wire format with the minimum
 * fields the view reads.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { screen, waitFor, fireEvent } from '@testing-library/react'
import { render } from '@/test/test-utils'
import type { GateEntry, Issue } from '@/lib/bindings'
import { axeViolations } from '@/test/axe'

const { mockBdGateList, mockBdGateResolve } = vi.hoisted(() => ({
  mockBdGateList: vi.fn(),
  mockBdGateResolve: vi.fn(),
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    bdGateList: mockBdGateList,
    bdGateResolve: mockBdGateResolve,
  },
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

const importSut = () => import('./GatesView')

/** Build a minimal Issue fixture that satisfies the bindings
 * type. The view only reads `id`, `title`, `status`, `priority`,
 * and `created_at` — every other field is defaulted. */
function makeGateIssue(
  overrides: Partial<Issue> & { id: string; status: string }
): Issue {
  return {
    id: overrides.id,
    title: overrides.title ?? `Gate ${overrides.id}`,
    status: overrides.status,
    priority: overrides.priority ?? 2,
    issue_type: 'gate',
    created_at: overrides.created_at ?? '2026-06-25T00:00:00Z',
    updated_at: null,
    closed_at: null,
    description: null,
    owner: null,
    labels: [],
    dependencies: [],
    dependents: [],
    dependency_count: 0,
    dependent_count: 0,
    comment_count: 0,
    parent: null,
    acceptance_criteria: null,
    external_ref: null,
  } as Issue
}

/** Build a GateEntry — the Rust command maps each Issue to
 * `{ issue, is_closed }` where `is_closed` derives from the
 * status string (`closed` => true, everything else => false). */
function makeEntry(issue: Issue, isClosed: boolean): GateEntry {
  return { issue, isClosed }
}

describe('GatesView', () => {
  beforeEach(() => {
    mockBdGateList.mockReset()
    mockBdGateResolve.mockReset()
  })

  it('resolves an open gate with a reason and refetches (Collier-nk0)', async () => {
    mockBdGateList.mockResolvedValue({
      status: 'ok',
      data: [
        makeEntry(makeGateIssue({ id: 'bd-gate-1', status: 'open' }), false),
        makeEntry(makeGateIssue({ id: 'bd-gate-2', status: 'closed' }), true),
      ] as GateEntry[],
    })
    mockBdGateResolve.mockResolvedValue({ status: 'ok', data: null })

    const { GatesView } = await importSut()
    render(<GatesView cwd="/fake" onOpenIssue={() => undefined} />)

    // Only the open gate offers Resolve.
    const buttons = await screen.findAllByTestId('gate-resolve')
    expect(buttons).toHaveLength(1)
    fireEvent.click(buttons[0] as HTMLElement)
    fireEvent.change(screen.getByTestId('gate-resolve-reason'), {
      target: { value: ' approved ' },
    })
    fireEvent.click(screen.getByTestId('gate-resolve-confirm'))

    await waitFor(() => {
      expect(mockBdGateResolve).toHaveBeenCalledWith(
        '/fake',
        'bd-gate-1',
        'approved'
      )
    })
    await waitFor(() => {
      expect(screen.queryByTestId('gate-resolve-form')).toBeNull()
    })
    expect(mockBdGateList.mock.calls.length).toBeGreaterThan(1)
  })

  it('shows the bd error and keeps the form when resolving fails', async () => {
    mockBdGateList.mockResolvedValue({
      status: 'ok',
      data: [
        makeEntry(makeGateIssue({ id: 'bd-gate-1', status: 'open' }), false),
      ] as GateEntry[],
    })
    mockBdGateResolve.mockResolvedValue({
      status: 'error',
      error: { type: 'NonZeroExit', code: 1, stderr: 'gate not found' },
    })

    const { GatesView } = await importSut()
    render(<GatesView cwd="/fake" onOpenIssue={() => undefined} />)

    fireEvent.click(await screen.findByTestId('gate-resolve'))
    fireEvent.click(screen.getByTestId('gate-resolve-confirm'))

    expect(await screen.findByTestId('gate-resolve-error')).toBeInTheDocument()
    expect(mockBdGateResolve).toHaveBeenCalledWith('/fake', 'bd-gate-1', null)
    expect(screen.getByTestId('gate-resolve-form')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('gate-resolve-cancel'))
    expect(screen.queryByTestId('gate-resolve-form')).toBeNull()
  })

  it('renders one row per gate with status + priority + age', async () => {
    mockBdGateList.mockResolvedValue({
      status: 'ok',
      data: [
        makeEntry(makeGateIssue({ id: 'bd-gate-1', status: 'open' }), false),
        makeEntry(makeGateIssue({ id: 'bd-gate-2', status: 'closed' }), true),
      ] as GateEntry[],
    })

    const { GatesView } = await importSut()
    render(<GatesView cwd="/fake" onOpenIssue={() => undefined} />)

    await waitFor(() => {
      expect(screen.getByTestId('gates-list')).toBeInTheDocument()
    })

    const rows = screen.getAllByTestId('gate-row')
    expect(rows).toHaveLength(2)
    // Identity + lifecycle state surface as data-* so QA selectors
    // can drill in without parsing text content.
    expect(rows[0]?.getAttribute('data-gate-id')).toBe('bd-gate-1')
    expect(rows[0]?.getAttribute('data-gate-closed')).toBe('false')
    expect(rows[1]?.getAttribute('data-gate-id')).toBe('bd-gate-2')
    expect(rows[1]?.getAttribute('data-gate-closed')).toBe('true')
    // Tempo-02 package 5: no axe violations in this state.
    expect(await axeViolations(document.body)).toEqual([])
  })

  it('renders the empty state when there are no gates', async () => {
    mockBdGateList.mockResolvedValue({
      status: 'ok',
      data: [] as GateEntry[],
    })

    const { GatesView } = await importSut()
    render(<GatesView cwd="/fake" onOpenIssue={() => undefined} />)

    await waitFor(() => {
      expect(screen.getByTestId('gates-empty')).toBeInTheDocument()
    })
    expect(screen.queryByTestId('gates-list')).not.toBeInTheDocument()
  })

  it('renders the error state when bdGateList fails', async () => {
    mockBdGateList.mockResolvedValue({
      status: 'error',
      error: {
        type: 'NonZeroExit',
        code: 1,
        stdout: '',
        stderr: 'fatal: not a beads repository',
      },
    })

    const { GatesView } = await importSut()
    render(<GatesView cwd="/fake" onOpenIssue={() => undefined} />)

    await waitFor(() => {
      expect(screen.getByTestId('gates-error')).toBeInTheDocument()
    })
    screen.getByTestId('gates-error-retry').click()
    expect(screen.getByTestId('gates-error').textContent).toContain(
      'not a beads repository'
    )
    expect(screen.queryByTestId('gates-list')).not.toBeInTheDocument()
    expect(screen.queryByTestId('gates-empty')).not.toBeInTheDocument()
  })

  it('clicking a row calls onOpenIssue with the gate id', async () => {
    mockBdGateList.mockResolvedValue({
      status: 'ok',
      data: [
        makeEntry(makeGateIssue({ id: 'bd-gate-7', status: 'open' }), false),
      ] as GateEntry[],
    })

    const onOpenIssue = vi.fn()
    const { GatesView } = await importSut()
    render(<GatesView cwd="/fake" onOpenIssue={onOpenIssue} />)

    await waitFor(() => {
      expect(screen.getByTestId('gates-list')).toBeInTheDocument()
    })

    const row = screen.getByTestId('gate-row')
    await fireEvent.click(row)
    expect(onOpenIssue).toHaveBeenCalledWith('bd-gate-7')
  })

  it('toggling "Show closed" refetches with includeClosed=true', async () => {
    // Two-step fetch: initial open-only, then expand to include
    // closed. The Rust command reads the `includeClosed` arg and
    // passes `--all` to `bd gate list`; the test verifies the
    // toggle flows through to the IPC boundary.
    mockBdGateList
      .mockResolvedValueOnce({
        status: 'ok',
        data: [
          makeEntry(makeGateIssue({ id: 'bd-gate-1', status: 'open' }), false),
        ] as GateEntry[],
      })
      .mockResolvedValueOnce({
        status: 'ok',
        data: [
          makeEntry(makeGateIssue({ id: 'bd-gate-1', status: 'open' }), false),
          makeEntry(makeGateIssue({ id: 'bd-gate-2', status: 'closed' }), true),
        ] as GateEntry[],
      })

    const { GatesView } = await importSut()
    render(<GatesView cwd="/fake" onOpenIssue={() => undefined} />)

    await waitFor(() => {
      expect(screen.getByTestId('gates-list')).toBeInTheDocument()
    })
    expect(mockBdGateList).toHaveBeenLastCalledWith('/fake', false)

    const toggle = screen.getByTestId('gates-toggle-include-closed')
    await fireEvent.click(toggle)

    await waitFor(() => {
      expect(mockBdGateList).toHaveBeenLastCalledWith('/fake', true)
    })
    // aria/data state mirrors the boolean. Re-query after the
    // refetch so the toggle reflects the post-click includeClosed
    // value (the initial `toggle` reference may be stale by the
    // time the React reconciler flushes).
    await waitFor(() => {
      expect(
        screen
          .getByTestId('gates-toggle-include-closed')
          .getAttribute('data-active')
      ).toBe('true')
    })
    await waitFor(() => {
      expect(screen.getAllByTestId('gate-row')).toHaveLength(2)
    })
  })

  it('renders gates with non-built-in (custom) statuses without crashing', async () => {
    // M6 R-Custom-Status: a workspace with `bd config set
    // status.custom "review:wip"` can produce gates carrying a
    // non-built-in status. The view must render them (the StatusPill
    // falls back to the muted palette) — this guards against a
    // future refactor that re-introduces the closed enum.
    mockBdGateList.mockResolvedValue({
      status: 'ok',
      data: [
        makeEntry(makeGateIssue({ id: 'bd-gate-1', status: 'review' }), false),
        makeEntry(makeGateIssue({ id: 'bd-gate-2', status: 'on_hold' }), false),
      ] as GateEntry[],
    })

    const { GatesView } = await importSut()
    render(<GatesView cwd="/fake" onOpenIssue={() => undefined} />)

    await waitFor(() => {
      expect(screen.getByTestId('gates-list')).toBeInTheDocument()
    })

    const rows = screen.getAllByTestId('gate-row')
    expect(rows).toHaveLength(2)
    expect(rows[0]?.getAttribute('data-gate-status')).toBe('review')
    expect(rows[1]?.getAttribute('data-gate-status')).toBe('on_hold')
  })

  it('falls back to the empty state when bdGateList returns ok with null data', async () => {
    // Defensive branch at GatesView.tsx:240: `const entries = data ?? []`.
    // The Rust contract is `Result<GateEntry[], BdError>`, so a literal
    // null in `data` shouldn't arise from the bindings in production —
    // but the `??` is the safety net if the queryFn ever returns a
    // nullish value (e.g. a future refactor that conditionally
    // returns the field). We cast the mock to simulate that reachable
    // shape without touching the production code.
    //
    // Note: React Query v5 throws when a queryFn returns `undefined`
    // (see `@tanstack/query-core/src/query.ts`'s `data is undefined`
    // guard), so `null` is the only nullish value the `??` branch can
    // realistically observe through the public queryFn contract.
    mockBdGateList.mockResolvedValue({
      status: 'ok',
      data: null,
    } as unknown as { status: 'ok'; data: GateEntry[] })

    const { GatesView } = await importSut()
    render(<GatesView cwd="/fake" onOpenIssue={() => undefined} />)

    await waitFor(() => {
      expect(screen.getByTestId('gates-empty')).toBeInTheDocument()
    })
    expect(screen.queryByTestId('gates-list')).not.toBeInTheDocument()
    expect(screen.queryByTestId('gates-error')).not.toBeInTheDocument()
  })
})

// `relativeAge` (GatesView.tsx:149-157) reads `Date.now()` directly,
// so we freeze the wall clock to make the four branches deterministic
// without fighting the real system clock. The fixture timestamps are
// chosen relative to the freeze so the assertions are stable across any
// host that runs the suite.
describe('GatesView - relative age format', () => {
  const FROZEN_NOW = new Date('2026-06-25T00:00:00.000Z')

  beforeEach(() => {
    // Only fake `Date` — the React Query queryFn awaits via
    // microtasks, which must continue to resolve normally.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(FROZEN_NOW)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([
    {
      label: 'invalid timestamp falls back to the raw value',
      created_at: 'not-a-real-date',
      expected: 'not-a-real-date',
    },
    {
      label: 'shows "just now" when < 1 minute old',
      created_at: '2026-06-24T23:59:30.000Z', // 30s ago
      expected: 'just now',
    },
    {
      label: 'shows "Xm ago" when < 1 hour old',
      created_at: '2026-06-24T23:55:00.000Z', // 5m ago
      expected: '5m ago',
    },
    {
      label: 'shows "Xh ago" when < 1 day old',
      created_at: '2026-06-24T22:00:00.000Z', // 2h ago
      expected: '2h ago',
    },
  ])('renders age label: $label', async ({ created_at, expected }) => {
    mockBdGateList.mockResolvedValue({
      status: 'ok',
      data: [
        makeEntry(
          makeGateIssue({ id: 'bd-gate-age', status: 'open', created_at }),
          false
        ),
      ] as GateEntry[],
    })

    const { GatesView } = await importSut()
    render(<GatesView cwd="/fake" onOpenIssue={() => undefined} />)

    await waitFor(() => {
      expect(screen.getByTestId('gates-list')).toBeInTheDocument()
    })

    const row = screen.getByTestId('gate-row')
    expect(row.textContent).toContain(expected)
  })
})
