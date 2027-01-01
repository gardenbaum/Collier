import { describe, it, expect, beforeEach, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { render } from '@/test/test-utils'
import type { AuditEntry } from '@/lib/bindings'
import { ActivityView } from './ActivityView'

const { cmd } = vi.hoisted(() => ({
  cmd: { bdAuditLog: vi.fn(), bdAuditEnable: vi.fn() },
}))
vi.mock('@/lib/tauri-bindings', () => ({ commands: cmd }))

const entry = (over: Partial<AuditEntry>): AuditEntry => ({
  id: 'int-1',
  kind: 'field_change',
  createdAt: '2027-01-01T08:57:40Z',
  actor: 'agent-a',
  issueId: 'fx-1',
  field: null,
  oldValue: null,
  newValue: null,
  model: null,
  toolName: null,
  exitCode: null,
  error: null,
  text: null,
  ...over,
})

const openLog = () => fireEvent.click(screen.getByTestId('activity-tab-audit'))

beforeEach(() => {
  vi.clearAllMocks()
})

describe('Activity — Agent log tab', () => {
  it('lists entries, filters by actor and kind, opens the issue', async () => {
    cmd.bdAuditLog.mockResolvedValue({
      status: 'ok',
      data: {
        enabled: true,
        truncated: false,
        entries: [
          entry({
            id: 'int-3',
            kind: 'tool_call',
            actor: 'agent-b',
            toolName: 'cargo test',
            exitCode: 101,
          }),
          entry({ id: 'int-2', kind: 'llm_call', model: 'm', text: 'hello' }),
          entry({
            id: 'int-1',
            field: 'status',
            oldValue: 'open',
            newValue: 'in_progress',
          }),
        ],
      },
    })
    const onOpenIssue = vi.fn()
    render(<ActivityView cwd="/r" onOpenIssue={onOpenIssue} />)
    openLog()
    const change = await screen.findByTestId('audit-item-int-1')
    expect(change).toHaveTextContent('status Open → In progress')
    expect(screen.getByTestId('audit-item-int-3')).toHaveTextContent(
      'cargo test · exit 101'
    )
    expect(screen.getByTestId('audit-item-int-2')).toHaveTextContent(
      'm · hello'
    )

    fireEvent.change(screen.getByTestId('audit-actor'), {
      target: { value: 'agent-b' },
    })
    expect(screen.queryByTestId('audit-item-int-1')).not.toBeInTheDocument()
    expect(screen.getByTestId('audit-item-int-3')).toBeInTheDocument()

    fireEvent.change(screen.getByTestId('audit-actor'), {
      target: { value: '' },
    })
    fireEvent.change(screen.getByTestId('audit-kind'), {
      target: { value: 'llm_call' },
    })
    const list = screen.getByTestId('audit-list')
    expect(within(list).queryByTestId('audit-item-int-3')).toBeNull()
    fireEvent.click(screen.getByTestId('audit-item-int-2'))
    expect(onOpenIssue).toHaveBeenCalledWith('fx-1')
  })

  it('offers to turn the log on', async () => {
    cmd.bdAuditLog.mockResolvedValue({
      status: 'ok',
      data: { enabled: false, truncated: false, entries: [] },
    })
    cmd.bdAuditEnable.mockResolvedValue({ status: 'ok', data: null })
    render(<ActivityView cwd="/r" onOpenIssue={vi.fn()} />)
    openLog()
    fireEvent.click(await screen.findByTestId('audit-enable'))
    await waitFor(() =>
      expect(cmd.bdAuditEnable).toHaveBeenCalledWith('/r', true)
    )
    expect(screen.queryByTestId('audit-empty')).not.toBeInTheDocument()
  })

  it('describes every kind and notes a cut log', async () => {
    cmd.bdAuditLog.mockResolvedValue({
      status: 'ok',
      data: {
        enabled: true,
        truncated: true,
        entries: [
          entry({
            id: 'a',
            kind: 'tool_call',
            toolName: 'lint',
            error: 'boom',
          }),
          entry({ id: 'b', kind: 'tool_call', toolName: 'fmt' }),
          entry({ id: 'c', kind: 'label', text: 'needs-review', actor: null }),
          entry({ id: 'd', kind: 'swarm_magic', issueId: null }),
          entry({
            id: 'e',
            field: 'priority',
            oldValue: '2',
            newValue: '1',
          }),
          entry({
            id: 'f',
            field: 'assignee',
            oldValue: null,
            newValue: 'ada',
          }),
          entry({ id: 'g', kind: 'field_change', text: 'raw' }),
        ],
      },
    })
    render(<ActivityView cwd="/r" onOpenIssue={vi.fn()} />)
    openLog()
    expect(await screen.findByTestId('audit-item-a')).toHaveTextContent(
      'lint · boom'
    )
    expect(screen.getByTestId('audit-item-b')).toHaveTextContent('fmt')
    expect(screen.getByTestId('audit-item-c')).toHaveTextContent('needs-review')
    expect(screen.getByTestId('audit-item-c')).toHaveTextContent('unknown')
    expect(screen.getByTestId('audit-item-d')).toHaveTextContent('swarm_magic')
    expect(screen.getByTestId('audit-item-d')).toBeDisabled()
    expect(screen.getByTestId('audit-item-e')).toHaveTextContent(
      'priority P2 → P1'
    )
    expect(screen.getByTestId('audit-item-f')).toHaveTextContent(
      'assignee none → ada'
    )
    expect(screen.getByTestId('audit-item-g')).toHaveTextContent('raw')
    expect(screen.getByTestId('audit-truncated')).toHaveTextContent('7')
  })

  it('shows read and enable errors', async () => {
    cmd.bdAuditLog.mockResolvedValueOnce({
      status: 'error',
      error: { type: 'IoError', message: 'disk gone' },
    })
    const { unmount } = render(<ActivityView cwd="/r" onOpenIssue={vi.fn()} />)
    openLog()
    expect(await screen.findByTestId('audit-error')).toBeInTheDocument()
    screen.getByTestId('audit-error-retry').click()
    unmount()

    cmd.bdAuditLog.mockResolvedValue({
      status: 'ok',
      data: { enabled: false, truncated: false, entries: [] },
    })
    cmd.bdAuditEnable.mockResolvedValue({
      status: 'error',
      error: { type: 'IoError', message: 'read-only' },
    })
    render(<ActivityView cwd="/r2" onOpenIssue={vi.fn()} />)
    openLog()
    fireEvent.click(await screen.findByTestId('audit-enable'))
    expect(await screen.findByTestId('audit-enable-error')).toBeInTheDocument()
  })
})
