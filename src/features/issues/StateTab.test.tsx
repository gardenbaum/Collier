import { describe, it, expect, beforeEach, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from '@/test/test-utils'
import { StateTab } from './StateTab'
import { WispList } from '../templates/WispList'

const { cmd, mockToast } = vi.hoisted(() => ({
  cmd: {
    bdStateList: vi.fn(),
    bdStateHistory: vi.fn(),
    bdSetState: vi.fn(),
    bdWispList: vi.fn(),
    bdPromote: vi.fn(),
  },
  mockToast: { success: vi.fn(), info: vi.fn(), error: vi.fn() },
}))
vi.mock('@/lib/tauri-bindings', () => ({ commands: cmd }))
vi.mock('sonner', () => ({ toast: mockToast }))

const ok = <T,>(data: T) => ({ status: 'ok', data })
const err = (message: string) => ({
  status: 'error',
  error: { type: 'IoError', message },
})

beforeEach(() => {
  vi.clearAllMocks()
  cmd.bdStateList.mockResolvedValue(
    ok([{ dimension: 'health', value: 'failing' }])
  )
  cmd.bdStateHistory.mockResolvedValue(
    ok([
      {
        id: 'c-1.1',
        at: '2026-12-24T09:00:00Z',
        actor: 'Claude',
        summary: 'Set health to failing',
        reason: 'CI red',
      },
      {
        id: 'c-1.0',
        at: '2026-12-23T09:00:00Z',
        actor: null,
        summary: 'Set mode to normal',
        reason: null,
      },
    ])
  )
})

describe('StateTab', () => {
  it('shows values and history, and sets a state with a reason', async () => {
    cmd.bdSetState.mockResolvedValue(ok(null))
    render(<StateTab cwd="/r" issueId="c-1" />)
    expect(await screen.findByTestId('state-chip')).toHaveTextContent(
      'health: failing'
    )
    const changes = screen.getAllByTestId('state-change')
    expect(changes[0]).toHaveTextContent('«CI red»')
    expect(changes[0]).toHaveTextContent('Claude')
    expect(changes[1]).not.toHaveTextContent('«')

    expect(screen.getByTestId('state-set')).toBeDisabled()
    fireEvent.click(screen.getByTestId('state-chip'))
    expect(screen.getByTestId('state-dimension')).toHaveValue('health')
    fireEvent.change(screen.getByTestId('state-value'), {
      target: { value: 'bad value' },
    })
    expect(screen.getByTestId('state-set')).toBeDisabled()
    fireEvent.change(screen.getByTestId('state-value'), {
      target: { value: 'healthy' },
    })
    fireEvent.change(screen.getByTestId('state-reason'), {
      target: { value: 'fixed' },
    })
    fireEvent.click(screen.getByTestId('state-set'))
    await waitFor(() =>
      expect(cmd.bdSetState).toHaveBeenCalledWith(
        '/r',
        'c-1',
        'health',
        'healthy',
        'fixed'
      )
    )
    await waitFor(() => expect(mockToast.success).toHaveBeenCalled())
    expect(screen.getByTestId('state-value')).toHaveValue('')
  })

  it('sends no empty reason and reports a failed write', async () => {
    cmd.bdSetState.mockResolvedValue(err('locked'))
    render(<StateTab cwd="/r" issueId="c-1" />)
    await screen.findByTestId('state-chip')
    fireEvent.change(screen.getByTestId('state-dimension'), {
      target: { value: 'mode' },
    })
    fireEvent.change(screen.getByTestId('state-value'), {
      target: { value: 'degraded' },
    })
    fireEvent.submit(screen.getByTestId('state-form'))
    await waitFor(() =>
      expect(cmd.bdSetState).toHaveBeenCalledWith(
        '/r',
        'c-1',
        'mode',
        'degraded',
        null
      )
    )
    await waitFor(() =>
      expect(mockToast.error).toHaveBeenCalledWith('I/O error: locked')
    )
  })

  it('shows an empty state and failed reads', async () => {
    cmd.bdStateList.mockResolvedValue(ok([]))
    cmd.bdStateHistory.mockResolvedValue(ok([]))
    const { unmount } = render(<StateTab cwd="/r" issueId="c-1" />)
    expect(await screen.findByTestId('state-empty')).toBeVisible()
    expect(screen.queryByTestId('state-history')).toBeNull()
    unmount()

    cmd.bdStateList.mockResolvedValue(err('no list'))
    const second = render(<StateTab cwd="/r" issueId="c-2" />)
    expect(await screen.findByTestId('state-error')).toHaveTextContent(
      'no list'
    )
    second.unmount()

    cmd.bdStateList.mockResolvedValue(ok([]))
    cmd.bdStateHistory.mockResolvedValue(err('no history'))
    render(<StateTab cwd="/r" issueId="c-3" />)
    expect(await screen.findByTestId('state-error')).toHaveTextContent(
      'no history'
    )
  })
})

describe('WispList', () => {
  it('lists wisps and keeps one', async () => {
    cmd.bdWispList.mockResolvedValue(
      ok([
        {
          id: 'w-1',
          title: 'Scratch',
          issueType: 'task',
          status: 'open',
          createdAt: null,
          wispType: 'patrol',
        },
        {
          id: 'w-2',
          title: 'Other',
          issueType: 'task',
          status: 'open',
          createdAt: null,
          wispType: null,
        },
      ])
    )
    cmd.bdPromote.mockResolvedValueOnce(ok(null))
    const onOpenIssue = vi.fn()
    render(<WispList cwd="/r" onOpenIssue={onOpenIssue} />)
    const rows = await screen.findAllByTestId('wisp-row')
    expect(rows[0]).toHaveTextContent('patrol')
    fireEvent.click(screen.getAllByTestId('wisp-promote')[0] as HTMLElement)
    await waitFor(() => expect(onOpenIssue).toHaveBeenCalledWith('w-1'))
    expect(cmd.bdPromote).toHaveBeenCalledWith('/r', 'w-1', null)

    cmd.bdPromote.mockResolvedValueOnce(err('gone'))
    fireEvent.click(screen.getAllByTestId('wisp-promote')[1] as HTMLElement)
    await waitFor(() =>
      expect(mockToast.error).toHaveBeenCalledWith('I/O error: gone')
    )
  })

  it('shows an empty list and a failed read', async () => {
    cmd.bdWispList.mockResolvedValue(ok([]))
    const { unmount } = render(<WispList cwd="/r" onOpenIssue={vi.fn()} />)
    expect(await screen.findByTestId('wisps-empty')).toBeVisible()
    unmount()
    cmd.bdWispList.mockResolvedValue(err('nope'))
    render(<WispList cwd="/r2" onOpenIssue={vi.fn()} />)
    expect(await screen.findByTestId('wisps-error')).toHaveTextContent('nope')
  })
})
