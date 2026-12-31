import { describe, it, expect, beforeEach, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from '@/test/test-utils'
import { ProvenanceTab } from './ProvenanceTab'
import { shortRef } from '@/hooks/useProvenance'

const { cmd, mockToast, openUrl } = vi.hoisted(() => ({
  cmd: { bdProvenanceLog: vi.fn(), bdProvenanceRecord: vi.fn() },
  mockToast: { success: vi.fn(), info: vi.fn(), error: vi.fn() },
  openUrl: vi.fn(() => Promise.resolve()),
}))

vi.mock('@/lib/tauri-bindings', () => ({ commands: cmd }))
vi.mock('sonner', () => ({ toast: mockToast }))
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl }))

const sha = '70cff0a1e2b3c4d5e6f708192a3b4c5d6e7f8091'
const events = [
  {
    id: 'e1',
    issueId: 'c-1',
    kind: 'land',
    reference: 'https://github.com/o/r/pull/349',
    refKind: 'pr',
    source: 'collier',
    actor: 'fabian',
    createdAt: '2026-12-24T07:45:21Z',
  },
  {
    id: 'e2',
    issueId: 'c-1',
    kind: 'commit',
    reference: sha,
    refKind: 'git-sha',
    source: 'git-hook',
    actor: null,
    createdAt: null,
  },
  {
    id: 'e3',
    issueId: 'c-1',
    kind: 'suspend',
    reference: null,
    refKind: null,
    source: 'orchestrator',
    actor: null,
    createdAt: null,
  },
]

beforeEach(() => {
  vi.clearAllMocks()
  cmd.bdProvenanceLog.mockResolvedValue({ status: 'ok', data: events })
})

describe('ProvenanceTab', () => {
  it('lists commits, PRs and other events', async () => {
    render(<ProvenanceTab cwd="/r" issueId="c-1" />)
    const rows = await screen.findAllByTestId('provenance-row')
    expect(rows).toHaveLength(3)
    expect(rows[0]).toHaveTextContent('Landed')
    expect(rows[0]).toHaveTextContent('collier · fabian')
    expect(rows[1]).toHaveTextContent('Commit70cff0a')
    expect(rows[2]).toHaveTextContent('Suspended')
    fireEvent.click(screen.getByText('https://github.com/o/r/pull/349'))
    expect(openUrl).toHaveBeenCalledWith('https://github.com/o/r/pull/349')
  })

  it('shows an empty log and a failed read', async () => {
    cmd.bdProvenanceLog.mockResolvedValueOnce({ status: 'ok', data: [] })
    const { unmount } = render(<ProvenanceTab cwd="/r" issueId="c-1" />)
    expect(await screen.findByTestId('provenance-empty')).toBeInTheDocument()
    unmount()
    cmd.bdProvenanceLog.mockResolvedValue({
      status: 'error',
      error: { type: 'NonZeroExit', code: 1, stdout: '', stderr: 'boom' },
    })
    render(<ProvenanceTab cwd="/r" issueId="c-2" />)
    expect(
      await screen.findByTestId('provenance-error', {}, { timeout: 5000 })
    ).toBeInTheDocument()
  })

  it('links a reference with a detected or chosen type', async () => {
    cmd.bdProvenanceRecord
      .mockResolvedValueOnce({
        status: 'ok',
        data: { inserted: true, reference: sha, refKind: 'git_sha' },
      })
      .mockResolvedValueOnce({
        status: 'ok',
        data: { inserted: false, reference: 'main', refKind: 'branch' },
      })
    render(<ProvenanceTab cwd="/r" issueId="c-1" />)
    const add = await screen.findByTestId('provenance-add')
    expect(add).toBeDisabled()
    fireEvent.change(screen.getByTestId('provenance-ref'), {
      target: { value: ' 70cff0a ' },
    })
    fireEvent.click(add)
    await waitFor(() =>
      expect(cmd.bdProvenanceRecord).toHaveBeenCalledWith(
        '/r',
        'c-1',
        'commit',
        '70cff0a',
        null
      )
    )
    await waitFor(() =>
      expect(mockToast.success).toHaveBeenCalledWith('Link added')
    )
    expect(screen.getByTestId('provenance-ref')).toHaveValue('')

    fireEvent.change(screen.getByTestId('provenance-kind'), {
      target: { value: 'land' },
    })
    fireEvent.change(screen.getByTestId('provenance-ref-kind'), {
      target: { value: 'branch' },
    })
    fireEvent.change(screen.getByTestId('provenance-ref'), {
      target: { value: 'main' },
    })
    fireEvent.click(add)
    await waitFor(() =>
      expect(cmd.bdProvenanceRecord).toHaveBeenLastCalledWith(
        '/r',
        'c-1',
        'land',
        'main',
        'branch'
      )
    )
    await waitFor(() =>
      expect(mockToast.info).toHaveBeenCalledWith('This link already exists')
    )
  })

  it('shows a refused link', async () => {
    cmd.bdProvenanceRecord.mockResolvedValue({
      status: 'error',
      error: { type: 'InvalidInput', message: 'commit deadbeef not found' },
    })
    render(<ProvenanceTab cwd="/r" issueId="c-1" />)
    fireEvent.change(await screen.findByTestId('provenance-ref'), {
      target: { value: 'deadbeef' },
    })
    fireEvent.click(screen.getByTestId('provenance-add'))
    expect(
      await screen.findByTestId('provenance-add-error')
    ).toBeInTheDocument()
  })

  it('shortens only full SHAs', () => {
    expect(shortRef(sha, 'git-sha')).toBe('70cff0a')
    expect(shortRef('main', 'branch')).toBe('main')
    expect(shortRef(sha, null)).toBe(sha)
  })
})
