import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@/test/test-utils'
import userEvent from '@testing-library/user-event'
import { ErrorReportDialog } from './ErrorReportDialog'
import { issueUrl } from './issue-url'
import { ErrorReportHost } from './ErrorReportHost'
import { useUIStore } from '@/store/ui-store'
import { clearRecentErrors, recordError } from '@/lib/recent-errors'
import { axeViolations } from '@/test/axe'

const { cmd, dialog, opener, mockToast } = vi.hoisted(() => ({
  cmd: {
    buildErrorReport: vi.fn(),
    saveErrorReport: vi.fn(),
    takeLastPanic: vi.fn(),
  },
  dialog: { save: vi.fn() },
  opener: { openUrl: vi.fn() },
  mockToast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}))

vi.mock('@/lib/tauri-bindings', () => ({ commands: cmd }))
vi.mock('@tauri-apps/plugin-dialog', () => dialog)
vi.mock('@tauri-apps/plugin-opener', () => opener)
vi.mock('sonner', () => ({ toast: mockToast }))

const writeText = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  clearRecentErrors()
  cmd.buildErrorReport.mockResolvedValue({ status: 'ok', data: 'REPORT' })
  cmd.takeLastPanic.mockResolvedValue(null)
  writeText.mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  })
  useUIStore.setState({ errorReport: null })
})

describe('ErrorReportDialog', () => {
  it('builds the report from the recent errors and lets the user copy it', async () => {
    recordError('bd failed', { code: 1 })
    render(<ErrorReportDialog open onOpenChange={() => undefined} />)
    const text = await screen.findByTestId('error-report-text')
    expect(text).toHaveValue('REPORT')
    const input = cmd.buildErrorReport.mock.calls[0]?.[0] as {
      recent_errors: string[]
      crash: string | null
    }
    expect(input.recent_errors[0]).toContain('bd failed {"code":1}')
    expect(input.crash).toBeNull()
    await userEvent.type(text, ' more')
    await userEvent.click(screen.getByTestId('error-report-copy'))
    expect(writeText).toHaveBeenCalledWith('REPORT more')
    expect(await axeViolations(document.body)).toEqual([])
  })

  it('saves the report to the chosen file and reports a failure', async () => {
    dialog.save.mockResolvedValueOnce('/tmp/r.md').mockResolvedValueOnce(null)
    cmd.saveErrorReport.mockResolvedValueOnce({ status: 'ok', data: null })
    render(<ErrorReportDialog open onOpenChange={() => undefined} />)
    await screen.findByTestId('error-report-text')
    await userEvent.click(screen.getByTestId('error-report-save'))
    await waitFor(() =>
      expect(cmd.saveErrorReport).toHaveBeenCalledWith('/tmp/r.md', 'REPORT')
    )
    expect(mockToast.success).toHaveBeenCalledWith('Error report saved')
    await userEvent.click(screen.getByTestId('error-report-save'))
    expect(cmd.saveErrorReport).toHaveBeenCalledTimes(1)

    dialog.save.mockResolvedValueOnce('/ro/r.md')
    cmd.saveErrorReport.mockResolvedValueOnce({
      status: 'error',
      error: { type: 'IoError', message: 'read-only' },
    })
    await userEvent.click(screen.getByTestId('error-report-save'))
    await waitFor(() =>
      expect(mockToast.error).toHaveBeenCalledWith(
        'Could not save the error report',
        expect.anything()
      )
    )
  })

  it('opens a GitHub issue, by clipboard when the report is long', async () => {
    const long = 'x'.repeat(7000)
    cmd.buildErrorReport.mockResolvedValueOnce({ status: 'ok', data: 'SHORT' })
    const { unmount } = render(
      <ErrorReportDialog open onOpenChange={() => undefined} />
    )
    await screen.findByTestId('error-report-text')
    await userEvent.click(screen.getByTestId('error-report-issue'))
    expect(opener.openUrl).toHaveBeenCalledWith(
      issueUrl('Error report', 'SHORT')
    )
    expect(writeText).not.toHaveBeenCalled()
    unmount()

    cmd.buildErrorReport.mockResolvedValueOnce({ status: 'ok', data: long })
    render(<ErrorReportDialog open onOpenChange={() => undefined} />)
    await screen.findByTestId('error-report-text')
    await userEvent.click(screen.getByTestId('error-report-issue'))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(long))
    expect(mockToast.info).toHaveBeenCalled()
    expect(issueUrl('t', long)).not.toContain('body=')
    expect(issueUrl('t', 'a b')).toContain('body=a+b')
  })

  it('shows why a report could not be built', async () => {
    cmd.buildErrorReport.mockResolvedValue({
      status: 'error',
      error: { type: 'IoError', message: 'nope' },
    })
    render(<ErrorReportDialog open onOpenChange={() => undefined} />)
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.getByTestId('error-report-copy')).toBeDisabled()
  })
})

describe('ErrorReportHost', () => {
  it('opens from the store and closes back to null', async () => {
    render(<ErrorReportHost />)
    expect(screen.queryByTestId('error-report-dialog')).toBeNull()
    useUIStore.getState().setErrorReport({})
    expect(await screen.findByTestId('error-report-dialog')).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(useUIStore.getState().errorReport).toBeNull())
  })

  it('offers a report after a crash of the last run', async () => {
    cmd.takeLastPanic.mockResolvedValue('panicked at main.rs')
    render(<ErrorReportHost />)
    await waitFor(() => expect(mockToast.warning).toHaveBeenCalled())
    const options = mockToast.warning.mock.calls[0]?.[1] as {
      action: { onClick: () => void }
    }
    options.action.onClick()
    expect(useUIStore.getState().errorReport).toEqual({})
  })
})
