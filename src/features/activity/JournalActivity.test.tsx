import { describe, it, expect, beforeEach, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from '@/test/test-utils'
import type { JournalEntry } from '@/lib/bindings'
import { ActivityView } from './ActivityView'
import { dayRows } from '@/lib/journal-rows'

const { cmd } = vi.hoisted(() => ({
  cmd: { bdJournal: vi.fn(), bdJournalEnable: vi.fn() },
}))
vi.mock('@/lib/tauri-bindings', () => ({ commands: cmd }))

const entry = (over: Partial<JournalEntry>): JournalEntry => ({
  seq: 1,
  at: '2026-12-23T08:45:16Z',
  op: 'update',
  issueId: 'fx-1',
  title: 'Refactor auth layer',
  actor: 'Claude',
  status: null,
  comment: null,
  ...over,
})

const openHistory = () => {
  fireEvent.click(screen.getByTestId('activity-tab-journal'))
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('Activity — History tab', () => {
  it('lists journal entries with actor and operation', async () => {
    cmd.bdJournal.mockResolvedValue({
      status: 'ok',
      data: {
        enabled: true,
        entries: [
          entry({
            seq: 3,
            op: 'delete',
            issueId: 'fx-9',
            title: 'fx-9',
            actor: '',
          }),
          entry({ seq: 2, op: 'comment', comment: 'looks good' }),
          entry({
            seq: 1,
            op: 'update',
            status: 'in_progress',
            actor: 'Ada',
          }),
          entry({ seq: 0, op: 'swarm_magic' }),
        ],
      },
    })
    const onOpenIssue = vi.fn()
    render(<ActivityView cwd="/r" onOpenIssue={onOpenIssue} />)
    expect(screen.getByTestId('activity-tab-session')).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    openHistory()
    const update = await screen.findByTestId('journal-item-1')
    expect(update).toHaveTextContent('changed · In progress')
    expect(update).toHaveTextContent('Ada')
    expect(screen.getByTestId('journal-item-2')).toHaveTextContent(
      'commented: looks good'
    )
    expect(screen.getByTestId('journal-item-3')).toHaveTextContent('unknown')
    expect(screen.getByTestId('journal-item-3')).toBeDisabled()
    expect(screen.getByTestId('journal-item-0')).toHaveTextContent(
      'swarm_magic'
    )
    fireEvent.click(update)
    expect(onOpenIssue).toHaveBeenCalledWith('fx-1')
  })

  it('offers to turn the journal on', async () => {
    cmd.bdJournal.mockResolvedValue({
      status: 'ok',
      data: { enabled: false, entries: [] },
    })
    cmd.bdJournalEnable.mockResolvedValue({ status: 'ok', data: true })
    render(<ActivityView cwd="/r" onOpenIssue={vi.fn()} />)
    openHistory()
    fireEvent.click(await screen.findByTestId('journal-enable'))
    await waitFor(() => expect(cmd.bdJournalEnable).toHaveBeenCalledWith('/r'))
    await waitFor(() => expect(cmd.bdJournal).toHaveBeenCalledTimes(2))
  })

  it('shows an empty journal, a failed read and a failed switch', async () => {
    cmd.bdJournal.mockResolvedValueOnce({
      status: 'ok',
      data: { enabled: true, entries: [] },
    })
    const { unmount } = render(<ActivityView cwd="/a" onOpenIssue={vi.fn()} />)
    openHistory()
    expect(await screen.findByTestId('journal-empty')).toBeInTheDocument()
    unmount()

    const failure = {
      status: 'error',
      error: { type: 'NonZeroExit', code: 1, stderr: 'no', stdout: '' },
    }
    cmd.bdJournal.mockResolvedValueOnce(failure)
    const second = render(<ActivityView cwd="/b" onOpenIssue={vi.fn()} />)
    openHistory()
    expect(await screen.findByTestId('journal-error')).toBeInTheDocument()
    screen.getByTestId('journal-error-retry').click()
    second.unmount()

    cmd.bdJournal.mockResolvedValue({
      status: 'ok',
      data: { enabled: false, entries: [] },
    })
    cmd.bdJournalEnable.mockResolvedValue(failure)
    render(<ActivityView cwd="/c" onOpenIssue={vi.fn()} />)
    openHistory()
    fireEvent.click(await screen.findByTestId('journal-enable'))
    expect(
      await screen.findByTestId('journal-enable-error')
    ).toBeInTheDocument()
  })
})

describe('dayRows', () => {
  it('groups entries by day', () => {
    const rows = dayRows(
      [
        entry({ seq: 3, at: '2026-12-23T10:00:00Z' }),
        entry({ seq: 2, at: '2026-12-23T09:00:00Z' }),
        entry({ seq: 1, at: '2026-12-20T09:00:00Z' }),
      ],
      'en',
      e => e.at
    )
    expect(rows.map(r => r.kind)).toEqual([
      'day',
      'entry',
      'entry',
      'day',
      'entry',
    ])
    expect(rows[0]).toMatchObject({ count: 2 })
  })
})
