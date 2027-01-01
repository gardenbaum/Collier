import { describe, it, expect, beforeEach, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from '@/test/test-utils'
import type { DuplicatePair } from '@/lib/bindings'
import { DuplicatesView } from './DuplicatesView'

const { mockFind, mockDuplicate, mockSupersede, mockToast } = vi.hoisted(
  () => ({
    mockFind: vi.fn(),
    mockDuplicate: vi.fn(),
    mockSupersede: vi.fn(),
    mockToast: { success: vi.fn(), info: vi.fn(), error: vi.fn() },
  })
)

vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    bdFindDuplicates: mockFind,
    bdMarkDuplicate: mockDuplicate,
    bdSupersede: mockSupersede,
  },
}))

vi.mock('sonner', () => ({ toast: mockToast }))

const pair = (a: string, b: string, similarity: number): DuplicatePair => ({
  aId: a,
  aTitle: `Title ${a}`,
  bId: b,
  bTitle: `Title ${b}`,
  similarity,
})

beforeEach(() => {
  vi.clearAllMocks()
})

describe('DuplicatesView', () => {
  it('lists candidate pairs with their similarity', async () => {
    mockFind.mockResolvedValue({
      status: 'ok',
      data: [pair('d-1', 'd-2', 0.82), pair('d-3', 'd-4', 0.5)],
    })
    const onOpenIssue = vi.fn()
    render(<DuplicatesView cwd="/r" onOpenIssue={onOpenIssue} />)
    expect(
      await screen.findByTestId('duplicate-pair-d-1-d-2')
    ).toHaveTextContent('82%')
    expect(mockFind).toHaveBeenCalledWith('/r', 0.5)
    fireEvent.click(screen.getByText('Title d-4'))
    expect(onOpenIssue).toHaveBeenCalledWith('d-4')
  })

  it('asks bd again when the threshold changes', async () => {
    mockFind.mockResolvedValue({ status: 'ok', data: [] })
    render(<DuplicatesView cwd="/r" onOpenIssue={vi.fn()} />)
    expect(await screen.findByTestId('duplicates-empty')).toBeInTheDocument()
    expect(screen.getByText('Loose')).toBeInTheDocument()
    fireEvent.change(screen.getByTestId('duplicates-threshold'), {
      target: { value: '0.3' },
    })
    await waitFor(() => expect(mockFind).toHaveBeenCalledWith('/r', 0.3))
  })

  it('closes one side as duplicate of the other and drops the pair', async () => {
    mockFind.mockResolvedValue({
      status: 'ok',
      data: [pair('d-1', 'd-2', 0.9)],
    })
    mockDuplicate.mockResolvedValue({ status: 'ok', data: null })
    render(<DuplicatesView cwd="/r" onOpenIssue={vi.fn()} />)
    fireEvent.click(await screen.findByTestId('duplicate-mark-b'))
    await waitFor(() =>
      expect(mockDuplicate).toHaveBeenCalledWith('/r', 'd-2', 'd-1')
    )
    await waitFor(() => expect(mockToast.success).toHaveBeenCalled())
    expect(screen.queryByTestId('duplicate-pair-d-1-d-2')).toBeNull()
  })

  it('marks the first side too and reports bd errors', async () => {
    mockFind.mockResolvedValue({
      status: 'ok',
      data: [pair('d-1', 'd-2', 0.9)],
    })
    mockDuplicate.mockResolvedValue({
      status: 'error',
      error: { type: 'NonZeroExit', code: 1, stderr: 'boom', stdout: '' },
    })
    render(<DuplicatesView cwd="/r" onOpenIssue={vi.fn()} />)
    fireEvent.click(await screen.findByTestId('duplicate-mark-a'))
    await waitFor(() =>
      expect(mockDuplicate).toHaveBeenCalledWith('/r', 'd-1', 'd-2')
    )
    await waitFor(() => expect(mockToast.error).toHaveBeenCalled())
    expect(screen.getByTestId('duplicate-pair-d-1-d-2')).toBeInTheDocument()
  })

  it('hides a pair for the session', async () => {
    mockFind.mockResolvedValue({
      status: 'ok',
      data: [pair('d-1', 'd-2', 0.9)],
    })
    render(<DuplicatesView cwd="/r" onOpenIssue={vi.fn()} />)
    fireEvent.click(await screen.findByTestId('duplicate-hide'))
    expect(screen.getByTestId('duplicates-empty')).toBeInTheDocument()
    expect(mockDuplicate).not.toHaveBeenCalled()
  })

  it('shows a failed search', async () => {
    mockFind.mockResolvedValue({
      status: 'error',
      error: { type: 'NonZeroExit', code: 1, stderr: 'no db', stdout: '' },
    })
    render(<DuplicatesView cwd="/r" onOpenIssue={vi.fn()} />)
    expect(await screen.findByTestId('duplicates-error')).toBeInTheDocument()
    screen.getByTestId('duplicates-error-retry').click()
  })
})
