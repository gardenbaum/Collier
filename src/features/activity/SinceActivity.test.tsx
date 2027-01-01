import { describe, it, expect, beforeEach, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from '@/test/test-utils'
import { ActivityView } from './ActivityView'
import { readSinceBookmark, writeSinceBookmark } from '@/lib/since-bookmark'

const { cmd } = vi.hoisted(() => ({
  cmd: { bdChangesSince: vi.fn(), bdJournal: vi.fn() },
}))
vi.mock('@/lib/tauri-bindings', () => ({ commands: cmd }))

const HEAD = 'a'.repeat(32)
const OLD = 'b'.repeat(32)

const openSince = () => {
  fireEvent.click(screen.getByTestId('activity-tab-since'))
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
})

describe('Activity — Since last visit', () => {
  it('starts without a bookmark and sets one at the newest commit', async () => {
    cmd.bdChangesSince.mockResolvedValue({
      status: 'ok',
      data: { head: HEAD, changes: [] },
    })
    render(<ActivityView cwd="/r" onOpenIssue={vi.fn()} />)
    openSince()
    const mark = await screen.findByTestId('since-mark-seen')
    expect(cmd.bdChangesSince).toHaveBeenCalledWith('/r', null)
    expect(screen.queryByTestId('since-empty')).toBeNull()
    fireEvent.click(mark)
    expect(readSinceBookmark('/r')).toEqual({
      hash: HEAD,
      at: expect.any(String),
    })
    await waitFor(() => expect(screen.getByTestId('since-empty')).toBeVisible())
    expect(screen.getByTestId('since-mark-seen')).toBeDisabled()
  })

  it('lists what changed since the bookmark and opens an issue', async () => {
    writeSinceBookmark('/r', { hash: OLD, at: null })
    cmd.bdChangesSince.mockResolvedValue({
      status: 'ok',
      data: {
        head: HEAD,
        changes: [
          {
            issueId: 'c-1',
            kind: 'modified',
            title: 'Login',
            changes: [
              { field: 'priority', old: '2', new: '0' },
              { field: 'status', old: 'open', new: null },
              { field: 'title', old: 'Log in', new: 'Login' },
            ],
          },
          { issueId: 'c-2', kind: 'added', title: null, changes: [] },
          { issueId: 'c-3', kind: 'removed', title: 'Gone', changes: [] },
        ],
      },
    })
    const onOpenIssue = vi.fn()
    render(<ActivityView cwd="/r" onOpenIssue={onOpenIssue} />)
    openSince()
    const rows = await screen.findAllByTestId('since-row')
    expect(cmd.bdChangesSince).toHaveBeenCalledWith('/r', OLD)
    expect(rows).toHaveLength(3)
    expect(rows[0]?.textContent).toContain('P2 → P0')
    expect(rows[0]?.textContent).toContain('Open → none')
    expect(rows[1]?.textContent).toContain('c-2')
    expect(rows[2]?.querySelector('button')).toBeNull()
    fireEvent.click(screen.getByText('Login'))
    expect(onOpenIssue).toHaveBeenCalledWith('c-1')
    expect(screen.getByTestId('since-activity').textContent).toContain(
      OLD.slice(0, 8)
    )
  })

  it('shows a failed read', async () => {
    cmd.bdChangesSince.mockResolvedValue({
      status: 'error',
      error: { type: 'IoError', message: 'no diff' },
    })
    render(<ActivityView cwd="/r" onOpenIssue={vi.fn()} />)
    openSince()
    expect(await screen.findByTestId('since-error')).toHaveTextContent(
      'I/O error: no diff'
    )
    screen.getByTestId('since-error-retry').click()
  })
})

it('reads the bookmark of the workspace it shows', async () => {
  writeSinceBookmark('/a', { hash: OLD, at: null })
  cmd.bdChangesSince.mockResolvedValue({
    status: 'ok',
    data: { head: HEAD, changes: [] },
  })
  const { rerender } = render(<ActivityView cwd="/a" onOpenIssue={vi.fn()} />)
  openSince()
  await waitFor(() =>
    expect(cmd.bdChangesSince).toHaveBeenCalledWith('/a', OLD)
  )
  rerender(<ActivityView cwd="/b" onOpenIssue={vi.fn()} />)
  await waitFor(() =>
    expect(cmd.bdChangesSince).toHaveBeenCalledWith('/b', null)
  )
})

describe('since bookmark storage', () => {
  it('ignores missing, broken and partial entries', () => {
    expect(readSinceBookmark('/x')).toBeNull()
    localStorage.setItem('collier.since:/x', '{')
    expect(readSinceBookmark('/x')).toBeNull()
    localStorage.setItem('collier.since:/x', '{"hash":""}')
    expect(readSinceBookmark('/x')).toBeNull()
    localStorage.setItem('collier.since:/x', '{"hash":"h","at":3}')
    expect(readSinceBookmark('/x')).toEqual({ hash: 'h', at: null })
  })

  it('survives a storage that refuses writes', () => {
    const spy = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new Error('full')
      })
    expect(() =>
      writeSinceBookmark('/x', { hash: 'h', at: null })
    ).not.toThrow()
    spy.mockRestore()
  })
})
