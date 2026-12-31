import { beforeEach, describe, expect, it } from 'vitest'
import { fireEvent, render, screen, within } from '@/test/test-utils'
import { issueRow } from '@/test/issue-rows'
import { seedWorkspaceRows } from '@/test/workspace-rows'
import { tabsOf, useIssueTabsStore } from '@/store/issue-tabs-store'
import { useWorkspaceStore } from '@/store/workspace-store'
import { noteFocus } from '@/lib/detail-draft'
import { IssueTabBar, IssueTabConfirm } from './IssueTabBar'

const REPO = '/tmp/tab-bar'
const ids = () =>
  tabsOf(useIssueTabsStore.getState(), REPO).tabs.map(tab => tab.id)

beforeEach(() => {
  localStorage.clear()
  useIssueTabsStore.setState({ byWorkspace: {}, confirmClose: null })
  useWorkspaceStore.setState({ repoPath: REPO, selectedIssueId: 'a' })
  const store = useIssueTabsStore.getState()
  store.pin(REPO, 'a')
  store.pin(REPO, 'b')
  store.show(REPO, 'c')
  store.show(REPO, 'a')
})

function renderBar() {
  return render(
    <section aria-labelledby="t">
      <IssueTabBar cwd={REPO} issueId="a" titleId="t" />
      <IssueTabConfirm cwd={REPO} />
    </section>
  )
}

describe('IssueTabBar', () => {
  it('lists the tabs with titles from the rows and marks the open one', () => {
    seedWorkspaceRows(REPO, [issueRow({ id: 'a', title: 'First issue' })])
    renderBar()
    const tabs = screen.getAllByTestId('issue-tab')
    expect(tabs.map(tab => tab.dataset.issueTab)).toEqual(['a', 'b', 'c'])
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true')
    expect(tabs[0]).toHaveTextContent('First issue')
    // Without a row the id stands in for the title.
    expect(tabs[1]).toHaveAttribute('title', 'b · b')
    expect(tabs[2]).toHaveAttribute('data-preview', 'true')
    expect(screen.getByRole('region')).toHaveAccessibleName('Issue details')
  })

  it('shows a tab on click, Enter or Space, and fixes it on a double click', () => {
    renderBar()
    const [, b, c] = screen.getAllByTestId('issue-tab')
    fireEvent.click(b as HTMLElement)
    expect(useWorkspaceStore.getState().selectedIssueId).toBe('b')
    fireEvent.keyDown(c as HTMLElement, { key: 'Enter' })
    expect(useWorkspaceStore.getState().selectedIssueId).toBe('c')
    fireEvent.keyDown(b as HTMLElement, { key: ' ' })
    expect(useWorkspaceStore.getState().selectedIssueId).toBe('b')
    fireEvent.keyDown(b as HTMLElement, { key: 'x' })
    fireEvent.doubleClick(c as HTMLElement)
    expect(tabsOf(useIssueTabsStore.getState(), REPO).tabs[2]?.preview).toBe(
      false
    )
  })

  it('closes a tab with its × or a middle click', () => {
    renderBar()
    const [a, b] = screen.getAllByTestId('issue-tab')
    fireEvent(
      b as HTMLElement,
      new MouseEvent('auxclick', { bubbles: true, button: 2 })
    )
    expect(ids()).toEqual(['a', 'b', 'c'])
    fireEvent(
      b as HTMLElement,
      new MouseEvent('auxclick', { bubbles: true, button: 1 })
    )
    expect(ids()).toEqual(['a', 'c'])
    fireEvent.click(within(a as HTMLElement).getByTestId('issue-tab-close'))
    expect(ids()).toEqual(['c'])
    expect(useWorkspaceStore.getState().selectedIssueId).toBe('c')
  })

  it('asks before × closes the open tab with input, not a background one', () => {
    render(
      <section data-testid="issue-detail-drawer" aria-labelledby="t">
        <IssueTabBar cwd={REPO} issueId="a" titleId="t" />
        <textarea aria-label="Comment" />
      </section>
    )
    const area = screen.getByLabelText('Comment') as HTMLTextAreaElement
    noteFocus(area)
    area.value = 'unsent'
    const [a, b] = screen.getAllByTestId('issue-tab')
    fireEvent.click(within(b as HTMLElement).getByTestId('issue-tab-close'))
    expect(ids()).toEqual(['a', 'c'])
    fireEvent(
      a as HTMLElement,
      new MouseEvent('auxclick', { bubbles: true, button: 1 })
    )
    expect(ids()).toEqual(['a', 'c'])
    expect(useIssueTabsStore.getState().confirmClose).toEqual({
      repo: REPO,
      id: 'a',
    })
  })
})

describe('IssueTabConfirm', () => {
  it('closes the tab on discard and keeps it on cancel', () => {
    useIssueTabsStore.getState().setConfirmClose({ repo: REPO, id: 'a' })
    const { rerender } = renderBar()
    expect(screen.getByTestId('issue-tab-confirm')).toHaveTextContent(
      'a has input that is not saved'
    )
    fireEvent.click(screen.getByText('Cancel'))
    expect(screen.queryByTestId('issue-tab-confirm')).toBeNull()
    expect(ids()).toContain('a')

    useIssueTabsStore.getState().setConfirmClose({ repo: REPO, id: 'a' })
    rerender(
      <section aria-labelledby="t">
        <IssueTabBar cwd={REPO} issueId="a" titleId="t" />
        <IssueTabConfirm cwd={REPO} />
      </section>
    )
    fireEvent.click(screen.getByTestId('issue-tab-discard'))
    expect(ids()).not.toContain('a')
    expect(useIssueTabsStore.getState().confirmClose).toBeNull()
  })

  it('stays hidden for another workspace', () => {
    useIssueTabsStore
      .getState()
      .setConfirmClose({ repo: '/elsewhere', id: 'a' })
    renderBar()
    expect(screen.queryByTestId('issue-tab-confirm')).toBeNull()
  })
})
