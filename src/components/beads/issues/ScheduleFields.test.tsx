import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render } from '@/test/test-utils'
import type { Issue } from '@/lib/bindings'
import type { IssueRow } from '@/lib/tauri-bindings'
import { toIssueRow } from '@/lib/issue-row'
import { fromDateInput } from '@/lib/schedule'
import { ScheduleFields } from './ScheduleFields'

const { mockBdUpdate, mockToast } = vi.hoisted(() => ({
  mockBdUpdate: vi.fn(),
  mockToast: vi.fn(),
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: { bdUpdate: mockBdUpdate },
}))

vi.mock('sonner', () => ({
  toast: { success: mockToast, error: vi.fn(), info: vi.fn() },
}))

const issue = {
  id: 'c-1',
  title: 't',
  status: 'open',
  priority: 2,
  issue_type: 'task',
  created_at: '2026-12-01T00:00:00Z',
  due_at: fromDateInput('2026-12-24', true),
  defer_until: null,
} as Issue

beforeEach(() => {
  vi.clearAllMocks()
  mockBdUpdate.mockResolvedValue({ status: 'ok', data: issue })
})

describe('ScheduleFields', () => {
  it('shows the stored dates in local form', () => {
    render(<ScheduleFields cwd="/repo" issue={issue} />)
    expect(screen.getByTestId('schedule-due-input')).toHaveValue('2026-12-24')
    expect(screen.getByTestId('schedule-defer-input')).toHaveValue('')
    expect(screen.queryByTestId('schedule-defer-clear')).toBeNull()
  })

  it('sends a picked deferral as the start of that local day', async () => {
    render(<ScheduleFields cwd="/repo" issue={issue} />)
    fireEvent.change(screen.getByTestId('schedule-defer-input'), {
      target: { value: '2027-01-10' },
    })
    await waitFor(() => expect(mockBdUpdate).toHaveBeenCalledTimes(1))
    expect(mockBdUpdate).toHaveBeenCalledWith('/repo', 'c-1', {
      defer: fromDateInput('2027-01-10', false),
    })
    await waitFor(() => expect(mockToast).toHaveBeenCalled())
  })

  it('clears the due date with an empty value', async () => {
    render(<ScheduleFields cwd="/repo" issue={issue} />)
    fireEvent.click(screen.getByTestId('schedule-due-clear'))
    await waitFor(() =>
      expect(mockBdUpdate).toHaveBeenCalledWith('/repo', 'c-1', { due: '' })
    )
  })

  it('patches the list row and the detail before bd answers', async () => {
    mockBdUpdate.mockImplementation(() => new Promise(() => undefined))
    const qc = new QueryClient()
    const listKey = ['beads', 'list', '/repo', {}]
    const showKey = ['beads', 'show', '/repo', 'c-1']
    qc.setQueryData<IssueRow[]>(listKey, [toIssueRow(issue)])
    qc.setQueryData<Issue>(showKey, issue)
    render(
      <QueryClientProvider client={qc}>
        <ScheduleFields cwd="/repo" issue={issue} />
      </QueryClientProvider>
    )
    fireEvent.click(screen.getByTestId('schedule-due-clear'))

    await waitFor(() =>
      expect(qc.getQueryData<IssueRow[]>(listKey)?.[0]?.due_at).toBeNull()
    )
    expect(qc.getQueryData<IssueRow[]>(listKey)).toEqual([
      { ...toIssueRow(issue), due_at: null },
    ])
    expect(qc.getQueryData<Issue>(showKey)?.due_at).toBeNull()
  })

  it('skips the write when the date did not change', () => {
    render(<ScheduleFields cwd="/repo" issue={issue} />)
    fireEvent.change(screen.getByTestId('schedule-due-input'), {
      target: { value: '2026-12-24' },
    })
    expect(mockBdUpdate).not.toHaveBeenCalled()
  })
})
