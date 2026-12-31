import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from '@/test/test-utils'
import { DiagnosticsDialog } from './DiagnosticsDialog'
import { useUIStore } from '@/store/ui-store'
import { axeViolations } from '@/test/axe'

const { mockDiagnostics, mockMeasure } = vi.hoisted(() => ({
  mockDiagnostics: vi.fn(),
  mockMeasure: vi.fn(),
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: { bdDiagnostics: mockDiagnostics, bdMeasureStartup: mockMeasure },
}))

const snapshot = {
  uptimeSecs: 60,
  callsTotal: 42,
  sharedReads: 19,
  callsLastMinute: 7,
  errorsLastMinute: 1,
  windowSize: 42,
  p50Ms: 80,
  p95Ms: 400,
  maxMs: 900,
  commands: [{ command: 'list', count: 30, p50Ms: 90, p95Ms: 410 }],
  watcherEvents: [
    { event: 'batch:delta', count: 4 },
    { event: 'batch:baseline', count: 1 },
  ],
}

beforeEach(() => {
  mockDiagnostics.mockResolvedValue(snapshot)
  mockMeasure.mockResolvedValue({
    status: 'ok',
    data: { runsMs: [30, 32, 31, 29, 33], medianMs: 31 },
  })
  useUIStore.setState({ diagnosticsOpen: false })
})

describe('DiagnosticsDialog', () => {
  it('renders nothing while closed', () => {
    render(<DiagnosticsDialog />)
    expect(screen.queryByTestId('diagnostics-dialog')).toBeNull()
    expect(mockDiagnostics).not.toHaveBeenCalled()
  })

  it('shows bd and cache figures and measures the bd start', async () => {
    useUIStore.setState({ diagnosticsOpen: true })
    render(<DiagnosticsDialog />)
    await waitFor(() =>
      expect(screen.getByTestId('diagnostics-calls-minute')).toHaveTextContent(
        '7'
      )
    )
    expect(
      screen.getByText('p50 80 ms · p95 400 ms · max 900 ms')
    ).toBeInTheDocument()
    expect(screen.getByTestId('diagnostics-watcher')).toHaveTextContent('5')
    expect(screen.getByTestId('diagnostics-shared-reads')).toHaveTextContent(
      '19'
    )
    expect(screen.getByTestId('diagnostics-workspaces')).toHaveTextContent(
      'of at most 6'
    )
    expect(screen.getByTestId('diagnostics-commands')).toHaveTextContent('list')

    fireEvent.click(screen.getByTestId('diagnostics-measure'))
    expect(await screen.findByTestId('diagnostics-startup')).toHaveTextContent(
      'median 31 ms (30 / 32 / 31 / 29 / 33 ms)'
    )
    expect(mockMeasure).toHaveBeenCalledWith(5)

    // Tempo-02 package 5: no axe violations while the dialog is open.
    expect(await axeViolations(document.body)).toEqual([])

    act(() => useUIStore.getState().setDiagnosticsOpen(false))
    expect(screen.queryByTestId('diagnostics-dialog')).toBeNull()
  })

  it('reports a failed measurement', async () => {
    mockMeasure.mockResolvedValue({
      status: 'error',
      error: { type: 'BdNotInPath' },
    })
    useUIStore.setState({ diagnosticsOpen: true })
    render(<DiagnosticsDialog />)
    fireEvent.click(await screen.findByTestId('diagnostics-measure'))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
  })
})
