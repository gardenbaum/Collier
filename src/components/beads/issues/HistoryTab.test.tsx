import { describe, it, expect, beforeEach, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from '@/test/test-utils'
import type { FieldChange, HistoryStep } from '@/lib/bindings'
import { HistoryTab } from './HistoryTab'
import { restoreInput } from '@/lib/history-restore'

const { cmd, mockToast } = vi.hoisted(() => ({
  cmd: { bdHistorySteps: vi.fn(), bdUpdate: vi.fn() },
  mockToast: { success: vi.fn(), info: vi.fn(), error: vi.fn() },
}))
vi.mock('@/lib/tauri-bindings', () => ({ commands: cmd }))
vi.mock('sonner', () => ({ toast: mockToast }))

const step = (over: Partial<HistoryStep>): HistoryStep => ({
  commit: 'c2',
  at: '2026-12-24T08:21:38Z',
  committer: 'root',
  created: false,
  changes: [],
  ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
})

describe('HistoryTab', () => {
  it('shows each field change with old and new values', async () => {
    cmd.bdHistorySteps.mockResolvedValue({
      status: 'ok',
      data: [
        step({
          changes: [
            { field: 'priority', old: '2', new: '0' },
            { field: 'status', old: 'open', new: 'in_progress' },
            { field: 'issue_type', old: 'task', new: 'bug' },
            { field: 'assignee', old: null, new: 'fabian' },
            { field: 'description', old: 'a', new: 'b' },
            { field: 'title', old: 'Old', new: 'New' },
          ],
        }),
        step({ commit: 'c1', created: true, at: 'not a date' }),
      ],
    })
    render(<HistoryTab cwd="/r" issueId="c-1" />)
    await waitFor(() => {
      expect(screen.getAllByTestId('history-row')).toHaveLength(2)
    })
    expect(cmd.bdHistorySteps).toHaveBeenCalledWith('/r', 'c-1')
    const change = (field: string) =>
      screen
        .getAllByTestId('history-change')
        .find(el => el.getAttribute('data-field') === field)?.textContent
    expect(change('priority')).toContain('P2 → P0')
    expect(change('status')).toContain('Open → In Progress')
    expect(change('issue_type')).toContain('Task → Bug')
    expect(change('assignee')).toContain('none → fabian')
    expect(change('title')).toContain('Old → New')
    expect(change('description')).not.toContain('→')
    expect(screen.getAllByTestId('history-row')[1]?.textContent).toContain(
      'not a date'
    )
  })

  it('restores an old value through bd update', async () => {
    cmd.bdHistorySteps.mockResolvedValue({
      status: 'ok',
      data: [step({ changes: [{ field: 'priority', old: '2', new: '0' }] })],
    })
    cmd.bdUpdate.mockResolvedValue({ status: 'ok', data: {} })
    render(<HistoryTab cwd="/r" issueId="c-1" />)
    fireEvent.click(await screen.findByTestId('history-restore'))
    await waitFor(() => {
      expect(cmd.bdUpdate).toHaveBeenCalledWith(
        '/r',
        'c-1',
        { priority: 2 },
        null
      )
    })
    await waitFor(() => expect(mockToast.success).toHaveBeenCalled())
  })

  it('reports a failed restore', async () => {
    cmd.bdHistorySteps.mockResolvedValue({
      status: 'ok',
      data: [step({ changes: [{ field: 'title', old: 'Old', new: 'New' }] })],
    })
    cmd.bdUpdate.mockResolvedValue({
      status: 'error',
      error: { type: 'IoError', message: 'locked' },
    })
    render(<HistoryTab cwd="/r" issueId="c-1" />)
    fireEvent.click(await screen.findByTestId('history-restore'))
    await waitFor(() => {
      expect(mockToast.error).toHaveBeenCalledWith('I/O error: locked')
    })
  })

  it('offers no restore where bd update cannot bring the value back', async () => {
    cmd.bdHistorySteps.mockResolvedValue({
      status: 'ok',
      data: [
        step({ changes: [{ field: 'status', old: 'closed', new: 'open' }] }),
      ],
    })
    render(<HistoryTab cwd="/r" issueId="c-1" />)
    await screen.findByTestId('history-change')
    expect(screen.queryByTestId('history-restore')).toBeNull()
  })
})

describe('restoreInput', () => {
  const input = (field: FieldChange['field'], old: string | null) =>
    restoreInput({ field, old, new: 'x' })

  it('maps each field to its bd update flag', () => {
    expect(input('title', 'T')).toEqual({ title: 'T' })
    expect(input('description', null)).toEqual({ description: '' })
    expect(input('description', 'd')).toEqual({ description: 'd' })
    expect(input('assignee', null)).toEqual({ assignee: '' })
    expect(input('assignee', 'a')).toEqual({ assignee: 'a' })
    expect(input('priority', '4')).toEqual({ priority: 4 })
    expect(input('issue_type', 'bug')).toEqual({ issueType: 'bug' })
    expect(input('status', 'open')).toEqual({ status: 'open' })
  })

  it('refuses what bd update cannot set', () => {
    expect(input('title', null)).toBeNull()
    expect(input('priority', '7')).toBeNull()
    expect(input('priority', null)).toBeNull()
    expect(input('issue_type', null)).toBeNull()
    expect(input('status', 'closed')).toBeNull()
    expect(input('status', null)).toBeNull()
  })
})
