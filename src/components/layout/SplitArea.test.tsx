import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@/test/test-utils'
import { useInactiveHalf } from '@/lib/split-half'
import { useIssueFilterStateAndActions } from '@/store/use-issue-filter-state'
import { useIssueLayoutStore } from '@/store/issue-layout-store'
import { splitOf, useSplitViewStore } from '@/store/split-view-store'
import { useWorkspaceStore } from '@/store/workspace-store'
import { SplitArea } from './SplitArea'

vi.mock('@/components/beads/ViewsRouter', () => ({
  ViewsRouter: () => {
    const inactive = useInactiveHalf()
    const live = useWorkspaceStore(s => s.activeView)
    const liveLayout = useIssueLayoutStore(s => s.layout)
    const { status } = useIssueFilterStateAndActions()
    return (
      <div data-testid="view">
        {`${inactive?.view ?? live}/${inactive?.layout ?? liveLayout}/${status.join(',')}`}
      </div>
    )
  },
}))

const REPO = '/tmp/split-area'

beforeEach(() => {
  localStorage.clear()
  useSplitViewStore.setState({ byWorkspace: {} })
  useWorkspaceStore.setState({ repoPath: REPO, activeView: 'list' })
  useIssueLayoutStore.setState({ layout: 'list', boardGroup: 'none' })
})

describe('SplitArea', () => {
  it('shows one active view without a split', () => {
    render(<SplitArea cwd={REPO} onOpenIssue={vi.fn()} />)
    const half = screen.getByTestId('split-half-left')
    expect(half).toHaveAttribute('data-half-active', 'true')
    expect(half).not.toHaveAttribute('role')
    expect(screen.getAllByTestId('view')).toHaveLength(1)
  })

  it('shows both halves with their own state and frames the active one', () => {
    useSplitViewStore.getState().toggle(REPO)
    useSplitViewStore.setState(state => {
      const split = splitOf(state, REPO)
      if (split === null) return state
      return {
        byWorkspace: {
          [REPO]: {
            ...split,
            other: {
              ...split.other,
              view: 'ready',
              filter: { ...split.other.filter, status: ['open'] },
            },
          },
        },
      }
    })
    render(<SplitArea cwd={REPO} onOpenIssue={vi.fn()} />)
    const left = screen.getByTestId('split-half-left')
    const right = screen.getByTestId('split-half-right')
    expect(left).toHaveAttribute('data-half-active', 'true')
    expect(left).toHaveAccessibleName('Left half')
    expect(right).toHaveAttribute('data-half-active', 'false')
    const [leftView, rightView] = screen.getAllByTestId('view')
    expect(leftView).toHaveTextContent('list/list/')
    expect(rightView).toHaveTextContent('ready/board/open')

    // A press in the other half makes it active and swaps the state.
    fireEvent.pointerDown(rightView as HTMLElement)
    expect(right).toHaveAttribute('data-half-active', 'true')
    expect(useWorkspaceStore.getState().activeView).toBe('ready')
    const [leftAfter, rightAfter] = screen.getAllByTestId('view')
    expect(leftAfter).toHaveTextContent('list/list/')
    expect(rightAfter).toHaveTextContent('ready/board/open')
    // Pressing the active half again changes nothing.
    fireEvent.pointerDown(rightAfter as HTMLElement)
    expect(splitOf(useSplitViewStore.getState(), REPO)?.active).toBe('right')

    // Focus moving into the other half activates it too.
    act(() => {
      fireEvent.focus(leftAfter as HTMLElement)
    })
    expect(splitOf(useSplitViewStore.getState(), REPO)?.active).toBe('left')
    fireEvent.focus(screen.getAllByTestId('view')[0] as HTMLElement)
    expect(splitOf(useSplitViewStore.getState(), REPO)?.active).toBe('left')
  })
})
