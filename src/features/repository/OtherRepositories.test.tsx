import { describe, it, expect, beforeEach, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from '@/test/test-utils'
import { axeViolations } from '@/test/axe'
import { OtherRepositories } from './OtherRepositories'

const cmd = vi.hoisted(() => ({
  bdRepos: vi.fn(),
  bdRepoAdd: vi.fn(),
  bdRepoRemove: vi.fn(),
  bdRepoSync: vi.fn(),
}))
vi.mock('@/lib/tauri-bindings', () => ({ commands: cmd }))

const dialog = vi.hoisted(() => ({ open: vi.fn() }))
vi.mock('@tauri-apps/plugin-dialog', () => dialog)

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('sonner', () => ({ toast }))

const ok = (data: unknown = null) => ({ status: 'ok', data })

describe('OtherRepositories', () => {
  beforeEach(() => {
    for (const f of [...Object.values(cmd), dialog.open]) f.mockReset()
    toast.success.mockReset()
    toast.error.mockReset()
  })

  it('adds a picked folder', async () => {
    cmd.bdRepos.mockResolvedValue(ok({ primary: '.', additional: [] }))
    cmd.bdRepoAdd.mockResolvedValue(ok())
    dialog.open.mockResolvedValueOnce(null).mockResolvedValueOnce('/work/plan')
    const user = userEvent.setup()
    render(<OtherRepositories cwd="/w" />)
    expect(await screen.findByTestId('repos-empty')).toBeInTheDocument()
    expect(screen.queryByTestId('repo-sync')).toBeNull()
    expect(await axeViolations(document.body)).toEqual([])
    await user.click(screen.getByTestId('repo-add'))
    expect(cmd.bdRepoAdd).not.toHaveBeenCalled()
    await user.click(screen.getByTestId('repo-add'))
    await waitFor(() =>
      expect(cmd.bdRepoAdd).toHaveBeenCalledWith('/w', '/work/plan')
    )
    expect(toast.success).toHaveBeenCalledWith(
      expect.stringContaining('/work/plan')
    )
  })

  it('syncs and reports what came in', async () => {
    cmd.bdRepos.mockResolvedValue(
      ok({ primary: '.', additional: ['/work/plan'] })
    )
    cmd.bdRepoSync.mockResolvedValue(ok({ imported: 2, synced: 1, skipped: 0 }))
    const user = userEvent.setup()
    render(<OtherRepositories cwd="/w" />)
    await user.click(await screen.findByTestId('repo-sync'))
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('2 issues imported')
    )
  })

  it('asks before removing and says how many issues left', async () => {
    cmd.bdRepos.mockResolvedValue(
      ok({ primary: '.', additional: ['/work/plan'] })
    )
    cmd.bdRepoRemove.mockResolvedValue(ok(1))
    const user = userEvent.setup()
    render(<OtherRepositories cwd="/w" />)
    await user.click(await screen.findByTestId('repo-remove'))
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByTestId('repo-remove-confirm')).toBeNull()
    await user.click(screen.getByTestId('repo-remove'))
    await user.click(screen.getByTestId('repo-remove-confirm'))
    await waitFor(() =>
      expect(cmd.bdRepoRemove).toHaveBeenCalledWith('/w', '/work/plan')
    )
    expect(toast.success).toHaveBeenCalledWith(
      'Removed /work/plan and 1 imported issue'
    )
  })

  it('shows bd errors', async () => {
    cmd.bdRepos.mockResolvedValueOnce({
      status: 'error',
      error: {
        type: 'NonZeroExit',
        code: 1,
        stdout: '',
        stderr:
          'repo list is not supported on a connected workspace (bd connect)',
      },
    })
    render(<OtherRepositories cwd="/w" />)
    expect(await screen.findByRole('alert')).toHaveTextContent(/server/i)
  })

  it('toasts a refused sync', async () => {
    cmd.bdRepos.mockResolvedValue(ok({ primary: '.', additional: ['/x'] }))
    cmd.bdRepoSync.mockResolvedValue({
      status: 'error',
      error: { type: 'InvalidInput', message: 'no issues.jsonl in /x' },
    })
    const user = userEvent.setup()
    render(<OtherRepositories cwd="/w" />)
    await user.click(await screen.findByTestId('repo-sync'))
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('no issues.jsonl in /x')
    )
  })
})
