import { describe, it, expect, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from '@/test/test-utils'
import { rowsMark, seedRows } from '@/lib/workspace-rows'
import { issueRow } from '@/test/issue-rows'
import { RowDependencyBadge } from './RowDependencyBadge'

const { mockDepList, mockDependents } = vi.hoisted(() => ({
  mockDepList: vi.fn(),
  mockDependents: vi.fn(),
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: { bdDepList: mockDepList, bdDepDependents: mockDependents },
}))

describe('RowDependencyBadge', () => {
  it('names blockers, parent and blocked issues on hover only', async () => {
    seedRows(
      '/w',
      [issueRow({ id: 'w-1', title: 'Migrate DB' })],
      rowsMark('/w')
    )
    mockDepList.mockResolvedValue({
      status: 'ok',
      data: [
        { dependency_id: 'w-1', dependency_type: 'blocks' },
        { dependency_id: 'w-epic', dependency_type: 'parent_child' },
      ],
    })
    mockDependents.mockResolvedValue({
      status: 'ok',
      data: [
        { dependency_id: 'w-3', dependency_type: 'blocks' },
        { dependency_id: 'w-4', dependency_type: 'related' },
      ],
    })
    render(
      <RowDependencyBadge cwd="/w" issueId="w-2" blockedBy={2} blocks={1} />
    )
    const badge = screen.getByTestId('row-dep-badge')
    expect(badge).not.toHaveAttribute('title')
    expect(mockDepList).not.toHaveBeenCalled()

    fireEvent.pointerEnter(badge)
    await waitFor(() =>
      expect(badge.getAttribute('title')).toBe(
        'Blocked by:\n  w-1 · Migrate DB\nParent:\n  w-epic\nBlocks:\n  w-3\nOther links:\n  w-4 (related)'
      )
    )
  })

  it('shows loading until the links arrive, and skips incoming without blocks', async () => {
    mockDepList.mockReturnValue(new Promise(() => undefined))
    mockDependents.mockClear()
    render(
      <RowDependencyBadge cwd="/x" issueId="x-1" blockedBy={1} blocks={0} />
    )
    const badge = screen.getByTestId('row-dep-badge')
    fireEvent.pointerEnter(badge)
    expect(badge).toHaveAttribute('title', 'Loading…')
    expect(mockDependents).not.toHaveBeenCalled()
  })

  it('says so when the links turn out empty', async () => {
    mockDepList.mockResolvedValue({ status: 'ok', data: [] })
    render(
      <RowDependencyBadge cwd="/y" issueId="y-1" blockedBy={1} blocks={0} />
    )
    const badge = screen.getByTestId('row-dep-badge')
    fireEvent.pointerEnter(badge)
    await waitFor(() =>
      expect(badge.getAttribute('title')).not.toBe('Loading…')
    )
    expect(badge.getAttribute('title')).toBeTruthy()
  })
})
