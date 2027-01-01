import { describe, it, expect, beforeEach, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from '@/test/test-utils'
import { MemoriesView } from './MemoriesView'

const { mockList, mockRemember, mockForget, mockToast } = vi.hoisted(() => ({
  mockList: vi.fn(),
  mockRemember: vi.fn(),
  mockForget: vi.fn(),
  mockToast: { success: vi.fn(), info: vi.fn(), error: vi.fn() },
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    bdMemories: mockList,
    bdRemember: mockRemember,
    bdForget: mockForget,
  },
}))

vi.mock('sonner', () => ({ toast: mockToast }))

const MEMORIES = [
  { key: 'auth-jwt', content: 'Auth uses JWT, not sessions' },
  { key: 'tests-race', content: 'Run tests with the race flag' },
]

const bdError = (stderr: string) => ({
  status: 'error',
  error: { type: 'NonZeroExit', code: 1, stderr, stdout: '' },
})

beforeEach(() => {
  vi.clearAllMocks()
  mockList.mockResolvedValue({ status: 'ok', data: MEMORIES })
})

describe('MemoriesView', () => {
  it('lists the notes and filters them locally', async () => {
    render(<MemoriesView cwd="/r" />)
    expect(await screen.findByTestId('memory-auth-jwt')).toHaveTextContent(
      'Auth uses JWT'
    )
    fireEvent.change(screen.getByTestId('memories-search'), {
      target: { value: 'RACE' },
    })
    expect(screen.queryByTestId('memory-auth-jwt')).toBeNull()
    expect(screen.getByTestId('memory-tests-race')).toBeInTheDocument()
    fireEvent.change(screen.getByTestId('memories-search'), {
      target: { value: 'nothing like this' },
    })
    expect(screen.getByTestId('memories-empty')).toHaveTextContent(
      'No matching notes'
    )
    expect(mockList).toHaveBeenCalledTimes(1)
  })

  it('says when the project has no notes yet', async () => {
    mockList.mockResolvedValue({ status: 'ok', data: [] })
    render(<MemoriesView cwd="/r" />)
    expect(await screen.findByTestId('memories-empty')).toHaveTextContent(
      'No project knowledge yet'
    )
  })

  it('saves a note with an optional key', async () => {
    mockRemember.mockResolvedValue({
      status: 'ok',
      data: { key: 'dolt', content: 'Pull before push' },
    })
    render(<MemoriesView cwd="/r" />)
    await screen.findByTestId('memory-auth-jwt')
    const save = screen.getByTestId('memories-save')
    expect(save).toBeDisabled()
    fireEvent.change(screen.getByTestId('memories-content'), {
      target: { value: ' Pull before push ' },
    })
    fireEvent.change(screen.getByTestId('memories-key'), {
      target: { value: 'dolt' },
    })
    fireEvent.click(save)
    await waitFor(() =>
      expect(mockRemember).toHaveBeenCalledWith(
        '/r',
        'Pull before push',
        'dolt'
      )
    )
    await waitFor(() => expect(mockToast.success).toHaveBeenCalled())
    expect(screen.getByTestId('memories-content')).toHaveValue('')
    await waitFor(() => expect(mockList).toHaveBeenCalledTimes(2))
  })

  it('sends no key when none is given and refuses a leading dash', async () => {
    mockRemember.mockResolvedValue(bdError('db locked'))
    render(<MemoriesView cwd="/r" />)
    await screen.findByTestId('memory-auth-jwt')
    fireEvent.change(screen.getByTestId('memories-content'), {
      target: { value: '-x' },
    })
    expect(screen.getByTestId('memories-save')).toBeDisabled()
    fireEvent.submit(screen.getByTestId('memories-form'))
    expect(mockRemember).not.toHaveBeenCalled()
    fireEvent.change(screen.getByTestId('memories-content'), {
      target: { value: 'note' },
    })
    fireEvent.click(screen.getByTestId('memories-save'))
    await waitFor(() =>
      expect(mockRemember).toHaveBeenCalledWith('/r', 'note', null)
    )
    expect(await screen.findByTestId('memories-save-error')).toHaveTextContent(
      'db locked'
    )
  })

  it('loads a note into the form for editing', async () => {
    render(<MemoriesView cwd="/r" />)
    fireEvent.click(await screen.findByTestId('memory-edit-auth-jwt'))
    expect(screen.getByTestId('memories-key')).toHaveValue('auth-jwt')
    expect(screen.getByTestId('memories-content')).toHaveValue(
      'Auth uses JWT, not sessions'
    )
  })

  it('deletes after a second click and can be cancelled', async () => {
    mockForget.mockResolvedValue({ status: 'ok', data: null })
    render(<MemoriesView cwd="/r" />)
    fireEvent.click(await screen.findByTestId('memory-delete-auth-jwt'))
    fireEvent.click(screen.getByTestId('memory-delete-cancel-auth-jwt'))
    expect(mockForget).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('memory-delete-auth-jwt'))
    fireEvent.click(screen.getByTestId('memory-delete-confirm-auth-jwt'))
    await waitFor(() =>
      expect(mockForget).toHaveBeenCalledWith('/r', 'auth-jwt')
    )
    await waitFor(() => expect(mockToast.success).toHaveBeenCalled())
  })

  it('reports a failed delete and a failed read', async () => {
    mockForget.mockResolvedValue(bdError('no such key'))
    render(<MemoriesView cwd="/r" />)
    fireEvent.click(await screen.findByTestId('memory-delete-tests-race'))
    fireEvent.click(screen.getByTestId('memory-delete-confirm-tests-race'))
    await waitFor(() => expect(mockToast.error).toHaveBeenCalled())
  })

  it('shows a failed read', async () => {
    mockList.mockResolvedValue(bdError('no db'))
    render(<MemoriesView cwd="/r" />)
    expect(await screen.findByTestId('memories-error')).toBeInTheDocument()
    screen.getByTestId('memories-error-retry').click()
  })
})
