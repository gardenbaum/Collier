import { describe, it, expect, beforeEach, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from '@/test/test-utils'
import type { Report } from '@/lib/bindings'
import { ReportsView } from './ReportsView'

const { cmd, dialog, mockToast } = vi.hoisted(() => ({
  cmd: { bdReport: vi.fn(), bdReportCsv: vi.fn() },
  dialog: { save: vi.fn() },
  mockToast: { success: vi.fn(), info: vi.fn(), error: vi.fn() },
}))
vi.mock('@/lib/tauri-bindings', () => ({ commands: cmd }))
vi.mock('@tauri-apps/plugin-dialog', () => dialog)
vi.mock('sonner', () => ({ toast: mockToast }))

const report: Report = {
  weeks: [
    { start: '2026-12-14', created: 2, done: 3 },
    { start: '2026-12-21', created: 1, done: 0 },
  ],
  leadTime: { count: 3, medianDays: 1, p85Days: 13.5 },
  openByPriority: [0, 1, 2, 3, 4].map(priority => ({
    priority,
    buckets: priority === 1 ? [1, 0, 2, 0] : [0, 0, 0, 0],
  })),
  epics: [{ id: 'e-1', title: 'Login', closed: 1, total: 4 }],
  open: 3,
}

beforeEach(() => {
  vi.clearAllMocks()
  cmd.bdReport.mockResolvedValue({ status: 'ok', data: report })
})

describe('ReportsView', () => {
  it('shows tiles, weeks, ages and epics', async () => {
    const onOpenIssue = vi.fn()
    render(<ReportsView cwd="/r" onOpenIssue={onOpenIssue} />)
    const tiles = await screen.findByTestId('reports-tiles')
    expect(cmd.bdReport).toHaveBeenCalledWith(
      '/r',
      expect.objectContaining({ weeks: 12 })
    )
    expect(tiles.textContent).toContain('1 day')
    expect(tiles.textContent).toContain('13.5 days')
    expect(screen.getAllByTestId('reports-week')).toHaveLength(2)
    // Newest week first in the table.
    expect(screen.getAllByTestId('reports-week')[0]?.textContent).toContain(
      '10'
    )
    expect(screen.getByTestId('reports-age').textContent).toContain('P1')
    fireEvent.click(screen.getByText('Login'))
    expect(onOpenIssue).toHaveBeenCalledWith('e-1')
  })

  it('switches the range and handles an empty report', async () => {
    cmd.bdReport.mockResolvedValue({
      status: 'ok',
      data: {
        ...report,
        weeks: [{ start: '2026-12-21', created: 0, done: 0 }],
        leadTime: { count: 0, medianDays: null, p85Days: null },
        epics: [],
      },
    })
    render(<ReportsView cwd="/r" onOpenIssue={vi.fn()} />)
    expect(await screen.findByTestId('reports-epics-empty')).toBeVisible()
    expect(screen.getByTestId('reports-tiles').textContent).toContain('–')
    fireEvent.click(screen.getByTestId('reports-range-4'))
    await waitFor(() => {
      expect(cmd.bdReport).toHaveBeenLastCalledWith(
        '/r',
        expect.objectContaining({ weeks: 4 })
      )
    })
    expect(screen.getByTestId('reports-range-4')).toHaveAttribute(
      'aria-pressed',
      'true'
    )
  })

  it('shows a failed read', async () => {
    cmd.bdReport.mockResolvedValue({
      status: 'error',
      error: { type: 'IoError', message: 'gone' },
    })
    render(<ReportsView cwd="/r" onOpenIssue={vi.fn()} />)
    expect(await screen.findByTestId('reports-error')).toHaveTextContent(
      'I/O error: gone'
    )
    screen.getByTestId('reports-error-retry').click()
    expect(screen.getByTestId('reports-export')).toBeDisabled()
  })

  it('exports CSV to the chosen file, or not at all', async () => {
    render(<ReportsView cwd="/r" onOpenIssue={vi.fn()} />)
    await screen.findByTestId('reports-tiles')
    dialog.save.mockResolvedValueOnce(null)
    fireEvent.click(screen.getByTestId('reports-export'))
    await waitFor(() => expect(dialog.save).toHaveBeenCalled())
    expect(cmd.bdReportCsv).not.toHaveBeenCalled()

    dialog.save.mockResolvedValueOnce('/tmp/r.csv')
    cmd.bdReportCsv.mockResolvedValueOnce({ status: 'ok', data: null })
    fireEvent.click(screen.getByTestId('reports-export'))
    await waitFor(() => expect(mockToast.success).toHaveBeenCalled())
    expect(cmd.bdReportCsv).toHaveBeenCalledWith(
      '/r',
      expect.objectContaining({ weeks: 12 }),
      '/tmp/r.csv'
    )

    dialog.save.mockResolvedValueOnce('/tmp/r.csv')
    cmd.bdReportCsv.mockResolvedValueOnce({
      status: 'error',
      error: { type: 'IoError', message: 'denied' },
    })
    fireEvent.click(screen.getByTestId('reports-export'))
    await waitFor(() =>
      expect(mockToast.error).toHaveBeenCalledWith('I/O error: denied')
    )
  })
})
