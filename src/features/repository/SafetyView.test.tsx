import { describe, it, expect, beforeEach, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from '@/test/test-utils'
import { SafetyView } from './SafetyView'
import { displayDestination } from '@/hooks/useSafety'

const { cmd, dialog, mockToast } = vi.hoisted(() => ({
  cmd: {
    bdBackupStatus: vi.fn(),
    bdBackupSync: vi.fn(),
    bdExportJsonl: vi.fn(),
    bdImportJsonl: vi.fn(),
    bdDoctor: vi.fn(),
    bdCompactPreview: vi.fn(),
    bdCompactHistory: vi.fn(),
    bdCompactCandidates: vi.fn(),
  },
  dialog: { open: vi.fn(), save: vi.fn() },
  mockToast: { success: vi.fn(), info: vi.fn(), error: vi.fn() },
}))

vi.mock('@/lib/tauri-bindings', () => ({ commands: cmd }))
vi.mock('@tauri-apps/plugin-dialog', () => dialog)
vi.mock('sonner', () => ({ toast: mockToast }))

const unset = { configured: false, destination: null, lastSync: null }
const set = {
  configured: true,
  destination: 'file:///backups/collier',
  lastSync: '2026-12-23T08:28:55Z',
}

beforeEach(() => {
  vi.clearAllMocks()
  cmd.bdBackupStatus.mockResolvedValue({ status: 'ok', data: unset })
  cmd.bdCompactCandidates.mockResolvedValue({ status: 'ok', data: [] })
})

describe('SafetyView — backup', () => {
  it('asks for a folder on the first backup', async () => {
    dialog.open.mockResolvedValue('/backups/collier')
    cmd.bdBackupSync.mockResolvedValue({ status: 'ok', data: set })
    render(<SafetyView cwd="/r" />)
    expect(await screen.findByTestId('safety-backup-status')).toHaveTextContent(
      'No backup folder'
    )
    fireEvent.click(screen.getByTestId('safety-backup-now'))
    await waitFor(() =>
      expect(cmd.bdBackupSync).toHaveBeenCalledWith('/r', '/backups/collier')
    )
    expect(await screen.findByTestId('safety-backup-status')).toHaveTextContent(
      'Backup folder: /backups/collier'
    )
    expect(mockToast.success).toHaveBeenCalledWith('Backup complete')
  })

  it('reuses the configured folder', async () => {
    cmd.bdBackupStatus.mockResolvedValue({ status: 'ok', data: set })
    cmd.bdBackupSync.mockResolvedValue({ status: 'ok', data: set })
    render(<SafetyView cwd="/r" />)
    await screen.findByText(/Backup folder/)
    fireEvent.click(screen.getByTestId('safety-backup-now'))
    await waitFor(() =>
      expect(cmd.bdBackupSync).toHaveBeenCalledWith('/r', null)
    )
    expect(dialog.open).not.toHaveBeenCalled()
  })

  it('does nothing when the folder picker is cancelled', async () => {
    dialog.open.mockResolvedValue(null)
    render(<SafetyView cwd="/r" />)
    await screen.findByTestId('safety-backup-status')
    fireEvent.click(screen.getByTestId('safety-backup-now'))
    await waitFor(() => expect(dialog.open).toHaveBeenCalled())
    expect(cmd.bdBackupSync).not.toHaveBeenCalled()
  })
})

describe('SafetyView — export and import', () => {
  it('exports to the chosen file', async () => {
    dialog.save.mockResolvedValue('/tmp/out.jsonl')
    cmd.bdExportJsonl.mockResolvedValue({ status: 'ok', data: 25 })
    render(<SafetyView cwd="/r" />)
    fireEvent.click(screen.getByTestId('safety-export-memories'))
    fireEvent.click(screen.getByTestId('safety-export-run'))
    await waitFor(() =>
      expect(cmd.bdExportJsonl).toHaveBeenCalledWith(
        '/r',
        '/tmp/out.jsonl',
        true
      )
    )
    await waitFor(() =>
      expect(mockToast.success).toHaveBeenCalledWith(
        '25 lines exported to /tmp/out.jsonl'
      )
    )
  })

  it('imports only after a dry run and a second click', async () => {
    dialog.open.mockResolvedValue('/tmp/in.jsonl')
    cmd.bdImportJsonl.mockImplementation((_cwd, _file, dryRun: boolean) =>
      Promise.resolve({
        status: 'ok',
        data: {
          created: 1,
          updated: 2,
          unchanged: 3,
          skipped: 0,
          memories: 2,
          dryRun,
        },
      })
    )
    render(<SafetyView cwd="/r" />)
    fireEvent.click(screen.getByTestId('safety-import-pick'))
    expect(
      await screen.findByTestId('safety-import-preview')
    ).toHaveTextContent('1 new, 2 updated, 3 unchanged, 0 skipped')
    expect(cmd.bdImportJsonl).toHaveBeenCalledTimes(1)
    expect(cmd.bdImportJsonl).toHaveBeenCalledWith('/r', '/tmp/in.jsonl', true)
    fireEvent.click(screen.getByTestId('safety-import-confirm'))
    await waitFor(() =>
      expect(cmd.bdImportJsonl).toHaveBeenCalledWith(
        '/r',
        '/tmp/in.jsonl',
        false
      )
    )
    await waitFor(() =>
      expect(screen.queryByTestId('safety-import-preview')).toBeNull()
    )
  })
})

describe('SafetyView — health', () => {
  it('runs bd doctor on demand and lists the checks', async () => {
    cmd.bdDoctor.mockResolvedValue({
      status: 'ok',
      data: {
        limited: true,
        checks: [
          {
            name: 'conventions.lint',
            status: 'warning',
            message: '9 of 10 open issues missing recommended sections',
            fix: 'bd lint',
          },
          {
            name: 'conventions.stale',
            status: 'ok',
            message: 'none',
            fix: null,
          },
        ],
      },
    })
    render(<SafetyView cwd="/r" />)
    expect(cmd.bdDoctor).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('safety-health-run'))
    const lint = await screen.findByTestId('safety-health-conventions.lint')
    expect(lint).toHaveAttribute('data-status', 'warning')
    expect(lint).toHaveTextContent('bd lint')
    expect(screen.getByTestId('safety-health-limited')).toBeInTheDocument()
  })
})

describe('SafetyView — errors and cancels', () => {
  const failure = {
    status: 'error',
    error: { type: 'NonZeroExit', code: 1, stderr: 'refused', stdout: '' },
  }

  it('shows a failed status read and a failed backup', async () => {
    cmd.bdBackupStatus.mockResolvedValue(failure)
    render(<SafetyView cwd="/r" />)
    expect(await screen.findByTestId('safety-backup-error')).toBeInTheDocument()
  })

  it('shows a failed backup, export, import and health check', async () => {
    cmd.bdBackupStatus.mockResolvedValue({ status: 'ok', data: set })
    cmd.bdBackupSync.mockResolvedValue(failure)
    cmd.bdExportJsonl.mockResolvedValue(failure)
    cmd.bdImportJsonl.mockResolvedValue(failure)
    cmd.bdDoctor.mockResolvedValue(failure)
    dialog.save.mockResolvedValue('/tmp/out.jsonl')
    dialog.open.mockResolvedValue('/tmp/in.jsonl')
    render(<SafetyView cwd="/r" />)
    await screen.findByText(/Backup folder/)
    fireEvent.click(screen.getByTestId('safety-backup-now'))
    fireEvent.click(screen.getByTestId('safety-export-run'))
    fireEvent.click(screen.getByTestId('safety-import-pick'))
    fireEvent.click(screen.getByTestId('safety-health-run'))
    for (const id of ['backup', 'export', 'import', 'health']) {
      expect(
        await screen.findByTestId(`safety-${id}-error`)
      ).toBeInTheDocument()
    }
  })

  it('changes the folder and ignores cancelled pickers', async () => {
    cmd.bdBackupStatus.mockResolvedValue({ status: 'ok', data: set })
    cmd.bdBackupSync.mockResolvedValue({ status: 'ok', data: set })
    dialog.open.mockResolvedValueOnce('/elsewhere').mockResolvedValue(null)
    dialog.save.mockResolvedValue(null)
    render(<SafetyView cwd="/r" />)
    await screen.findByText(/Backup folder/)
    fireEvent.click(screen.getByTestId('safety-backup-change'))
    await waitFor(() =>
      expect(cmd.bdBackupSync).toHaveBeenCalledWith('/r', '/elsewhere')
    )
    fireEvent.click(screen.getByTestId('safety-export-run'))
    fireEvent.click(screen.getByTestId('safety-import-pick'))
    await waitFor(() => expect(dialog.save).toHaveBeenCalled())
    await waitFor(() => expect(dialog.open).toHaveBeenCalledTimes(2))
    expect(cmd.bdExportJsonl).not.toHaveBeenCalled()
    expect(cmd.bdImportJsonl).not.toHaveBeenCalled()
  })

  it('cancels a previewed import', async () => {
    dialog.open.mockResolvedValue('/tmp/in.jsonl')
    cmd.bdImportJsonl.mockResolvedValue({
      status: 'ok',
      data: {
        created: 0,
        updated: 0,
        unchanged: 1,
        skipped: 0,
        memories: 0,
        dryRun: true,
      },
    })
    render(<SafetyView cwd="/r" />)
    fireEvent.click(screen.getByTestId('safety-import-pick'))
    fireEvent.click(await screen.findByTestId('safety-import-cancel'))
    expect(screen.queryByTestId('safety-import-preview')).toBeNull()
    expect(cmd.bdImportJsonl).toHaveBeenCalledTimes(1)
  })

  it('says when bd reports no checks', async () => {
    cmd.bdDoctor.mockResolvedValue({
      status: 'ok',
      data: { limited: false, checks: [] },
    })
    render(<SafetyView cwd="/r" />)
    fireEvent.click(screen.getByTestId('safety-health-run'))
    expect(await screen.findByTestId('safety-health-empty')).toBeInTheDocument()
    expect(screen.queryByTestId('safety-health-limited')).toBeNull()
  })
})

describe('displayDestination', () => {
  it('keeps a path that does not decode', () => {
    expect(displayDestination('file:///a/%E0')).toBe('/a/%E0')
  })

  it('shows file URLs as paths', () => {
    expect(displayDestination('file:///a/b%20c')).toBe('/a/b c')
    expect(displayDestination('https://doltremoteapi.dolthub.com/u/r')).toBe(
      'https://doltremoteapi.dolthub.com/u/r'
    )
  })
})

describe('SafetyView — compact', () => {
  const plan = {
    cutoffDate: '2026-09-25',
    oldCommits: 120,
    recentCommits: 20,
    totalCommits: 140,
  }

  it('previews, asks once more, then backs up and compacts', async () => {
    cmd.bdBackupStatus.mockResolvedValue({ status: 'ok', data: set })
    cmd.bdCompactPreview.mockResolvedValue({ status: 'ok', data: plan })
    cmd.bdCompactHistory.mockResolvedValue({
      status: 'ok',
      data: { commitsBefore: 140, commitsAfter: 21, freedBytes: 2_097_152 },
    })
    render(<SafetyView cwd="/r" />)
    await screen.findByText(/Backup folder/)
    const runButton = screen.getByTestId('safety-compact-run')
    expect(runButton).toBeDisabled()
    fireEvent.click(screen.getByTestId('safety-compact-preview'))
    expect(await screen.findByTestId('safety-compact-plan')).toHaveTextContent(
      '120 of 140 commits before 2026-09-25 become one; the 20 newer ones stay.'
    )
    expect(cmd.bdCompactPreview).toHaveBeenCalledWith('/r', 90)
    fireEvent.click(runButton)
    expect(runButton).toHaveTextContent('Really compact?')
    expect(cmd.bdCompactHistory).not.toHaveBeenCalled()
    fireEvent.click(runButton)
    await waitFor(() =>
      expect(cmd.bdCompactHistory).toHaveBeenCalledWith('/r', 90)
    )
    await waitFor(() =>
      expect(mockToast.success).toHaveBeenCalledWith(
        'History compacted: 140 → 21 commits, 2 MB freed'
      )
    )
    expect(screen.queryByTestId('safety-compact-plan')).toBeNull()
  })

  it('needs a new preview for other days, and a backup', async () => {
    cmd.bdCompactPreview.mockResolvedValue({ status: 'ok', data: plan })
    render(<SafetyView cwd="/r" />)
    expect(
      await screen.findByTestId('safety-compact-needs-backup')
    ).toBeVisible()
    fireEvent.click(screen.getByTestId('safety-compact-preview'))
    await screen.findByTestId('safety-compact-plan')
    expect(screen.getByTestId('safety-compact-run')).toBeDisabled()
    fireEvent.change(screen.getByTestId('safety-compact-days'), {
      target: { value: '30' },
    })
    expect(screen.queryByTestId('safety-compact-plan')).toBeNull()
  })

  it('says when there is nothing to compact, and shows errors', async () => {
    cmd.bdBackupStatus.mockResolvedValue({ status: 'ok', data: set })
    cmd.bdCompactPreview.mockResolvedValueOnce({
      status: 'ok',
      data: { ...plan, oldCommits: 0 },
    })
    render(<SafetyView cwd="/r" />)
    await screen.findByText(/Backup folder/)
    fireEvent.click(screen.getByTestId('safety-compact-preview'))
    expect(await screen.findByTestId('safety-compact-plan')).toHaveTextContent(
      'nothing to compact'
    )
    expect(screen.getByTestId('safety-compact-run')).toBeDisabled()
    cmd.bdCompactPreview.mockResolvedValueOnce({
      status: 'error',
      error: { type: 'IoError', message: 'locked' },
    })
    fireEvent.click(screen.getByTestId('safety-compact-preview'))
    expect(await screen.findByTestId('safety-compact-error')).toHaveTextContent(
      'I/O error: locked'
    )
  })

  it('lists old closed issues bd could summarize', async () => {
    cmd.bdCompactCandidates.mockResolvedValue({
      status: 'ok',
      data: [
        { id: 'c-1', title: 'Old login bug', sizeBytes: 137, ageDays: 113 },
      ],
    })
    render(<SafetyView cwd="/r" />)
    const list = await screen.findByTestId('safety-compact-candidates')
    expect(list).toHaveTextContent('Old login bug')
    expect(list).toHaveTextContent('closed 113 days ago')
  })

  it('shows an empty list and a failed read', async () => {
    const { unmount } = render(<SafetyView cwd="/r" />)
    expect(
      await screen.findByTestId('safety-compact-candidates-empty')
    ).toBeVisible()
    unmount()
    cmd.bdCompactCandidates.mockResolvedValue({
      status: 'error',
      error: { type: 'IoError', message: 'nope' },
    })
    render(<SafetyView cwd="/r2" />)
    expect(
      await screen.findByTestId('safety-compact-candidates-error')
    ).toHaveTextContent('I/O error: nope')
  })
})
