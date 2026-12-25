import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { registerRowNavigator } from '@/lib/row-navigator'
import { IssueDetailPane } from './IssueDetailPane'

vi.mock('./issues/IssueDetailView', () => ({
  IssueDetailView: ({ issueId }: { issueId: string }) => (
    <div data-testid="detail-view">{issueId}</div>
  ),
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: { bdShow: vi.fn(async () => ({ status: 'ok', data: null })) },
}))

function renderPane(issueId: string, onClose = vi.fn()) {
  const client = new QueryClient()
  const prefetch = vi.spyOn(client, 'prefetchQuery')
  const utils = render(
    <QueryClientProvider client={client}>
      <IssueDetailPane cwd="/r" issueId={issueId} onClose={onClose} />
    </QueryClientProvider>
  )
  return { ...utils, prefetch, onClose }
}

describe('IssueDetailPane', () => {
  let off: (() => void) | null = null
  afterEach(() => {
    off?.()
    off = null
  })

  it('is a labelled, focusable region with a close button', async () => {
    const { onClose } = renderPane('x-1')
    const pane = screen.getByTestId('issue-detail-drawer')
    expect(pane).toHaveAttribute('data-detail-pane', 'true')
    expect(pane).toHaveAttribute('tabindex', '-1')
    expect(pane).toHaveAccessibleName('beads.issueDetail.title')
    expect(screen.getByTestId('detail-view')).toHaveTextContent('x-1')

    await userEvent.click(screen.getByTestId('issue-detail-close'))
    expect(onClose).toHaveBeenCalled()
  })

  it('prefetches the rows around the open issue', () => {
    off = registerRowNavigator({
      ids: () => ['a', 'b', 'c', 'd'],
      reveal: vi.fn(),
    })
    const { prefetch } = renderPane('b')
    const keys = prefetch.mock.calls.map(([options]) => options.queryKey?.[3])
    expect(keys).toEqual(['c', 'a', 'd'])
  })

  it('prefetches nothing without a list', () => {
    const { prefetch } = renderPane('b')
    expect(prefetch).not.toHaveBeenCalled()
  })
})
