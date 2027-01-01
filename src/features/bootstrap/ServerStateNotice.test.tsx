import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, screen } from '@testing-library/react'
import { render } from '@/test/test-utils'
import { ServerStateNotice, SERVER_STATE_EVENT } from './ServerStateNotice'

type Handler = (event: { payload: unknown }) => void
const events = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  fail: false,
}))
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (name: string, handler: Handler) => {
    if (events.fail) throw new Error('no event bus')
    events.handlers.set(name, handler)
    return () => events.handlers.delete(name)
  }),
}))

const send = (payload: unknown) =>
  act(() => {
    events.handlers.get(SERVER_STATE_EVENT)?.({ payload })
  })

describe('ServerStateNotice', () => {
  beforeEach(() => {
    events.handlers.clear()
    events.fail = false
  })

  it('shows why the server is gone and hides when it is back', async () => {
    render(<ServerStateNotice cwd="/w" />)
    await vi.waitFor(() =>
      expect(events.handlers.has(SERVER_STATE_EVENT)).toBe(true)
    )
    expect(screen.queryByTestId('server-state-notice')).toBeNull()
    send({
      repoPath: '/w',
      reachable: false,
      error:
        'Error: cannot reach bd serve at http://127.0.0.1:47992: connection refused',
    })
    expect(screen.getByTestId('server-state-notice')).toHaveTextContent(
      'The bd server at http://127.0.0.1:47992 does not answer'
    )
    expect(screen.getByRole('alert')).toHaveTextContent(
      'what Collier read last'
    )
    send({ repoPath: '/w', reachable: true, error: null })
    expect(screen.queryByTestId('server-state-notice')).toBeNull()
  })

  it('ignores other workspaces and says something without bd text', async () => {
    render(<ServerStateNotice cwd="/w" />)
    await vi.waitFor(() =>
      expect(events.handlers.has(SERVER_STATE_EVENT)).toBe(true)
    )
    send({ repoPath: '/other', reachable: false, error: 'x' })
    expect(screen.queryByTestId('server-state-notice')).toBeNull()
    send({ repoPath: '/w', reachable: false, error: null })
    expect(screen.getByTestId('server-state-notice')).toHaveTextContent(
      'Server does not answer'
    )
  })

  it('drops the notice when the workspace changes', async () => {
    const view = render(<ServerStateNotice cwd="/w" />)
    await vi.waitFor(() =>
      expect(events.handlers.has(SERVER_STATE_EVENT)).toBe(true)
    )
    send({ repoPath: '/w', reachable: false, error: null })
    view.rerender(<ServerStateNotice cwd="/v" />)
    expect(screen.queryByTestId('server-state-notice')).toBeNull()
    // Back on /w without a new event: the old notice stays gone.
    view.rerender(<ServerStateNotice cwd="/w" />)
    expect(screen.queryByTestId('server-state-notice')).toBeNull()
  })

  it('survives a missing event bus', async () => {
    events.fail = true
    const view = render(<ServerStateNotice cwd="/w" />)
    view.unmount()
    expect(screen.queryByTestId('server-state-notice')).toBeNull()
  })
})
