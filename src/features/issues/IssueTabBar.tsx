/**
 * IssueTabBar — the open issues in the detail's header (Tempo-01
 * package 7). Fixed tabs first as they were opened, the preview tab
 * in italics. Click shows, double click fixes, a middle click or the
 * × closes. Above the tabs: «discard input?» when Cmd/Ctrl+W hit a
 * tab with input not saved yet (`IssueTabConfirm`).
 */
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useWorkspaceRow } from '@/lib/workspace-rows'
import { closeIssueTab, requestCloseIssueTab } from '@/hooks/useIssueTabs'
import {
  tabsOf,
  useIssueTabsStore,
  type IssueTab,
} from '@/store/issue-tabs-store'
import { useWorkspaceStore } from '@/store/workspace-store'

export interface IssueTabBarProps {
  cwd: string
  issueId: string
  /** The heading id the detail region is labelled by. */
  titleId: string
}

function TabButton({
  cwd,
  tab,
  active,
}: {
  cwd: string
  tab: IssueTab
  active: boolean
}) {
  const { t } = useTranslation()
  const row = useWorkspaceRow(cwd, tab.id)
  const title = row?.title ?? tab.id
  const ref = useRef<HTMLDivElement>(null)
  // The open tab stays in view when the bar scrolls.
  useEffect(() => {
    if (active)
      ref.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [active])
  return (
    <div
      ref={ref}
      role="tab"
      aria-selected={active}
      data-issue-tab={tab.id}
      data-preview={tab.preview ? 'true' : 'false'}
      data-testid="issue-tab"
      title={`${tab.id} · ${title}`}
      tabIndex={active ? 0 : -1}
      onClick={() => useWorkspaceStore.getState().openIssue(tab.id)}
      onDoubleClick={() => useIssueTabsStore.getState().pin(cwd, tab.id)}
      onAuxClick={event => {
        if (event.button !== 1) return
        event.preventDefault()
        requestCloseIssueTab(cwd, tab.id)
      }}
      onKeyDown={event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          useWorkspaceStore.getState().openIssue(tab.id)
        }
      }}
      className={cn(
        'group flex h-7 min-w-[56px] flex-[0_1_160px] cursor-default items-center gap-1 rounded-t-[var(--radius)] border border-b-0 pr-1 pl-2 text-xs select-none',
        active
          ? 'border-[color:var(--border)] bg-[color:var(--drawer)] text-[color:var(--foreground)]'
          : 'border-transparent text-[color:var(--muted-foreground)] hover:bg-[color:var(--sidebar-accent)]',
        tab.preview && 'italic'
      )}
    >
      <span className="min-w-0 truncate">{title}</span>
      {/* A mouse affordance only: a button inside role="tab" would be
          a nested control (WCAG 4.1.2). Keyboard users close a tab with
          Cmd/Ctrl+W, the tab's name is already announced. */}
      <span
        aria-hidden="true"
        title={t('issueTabs.close', { id: tab.id })}
        data-testid="issue-tab-close"
        onClick={event => {
          event.stopPropagation()
          requestCloseIssueTab(cwd, tab.id)
        }}
        className={cn(
          'ml-auto flex size-4 shrink-0 items-center justify-center rounded-sm hover:bg-[color:var(--sidebar-accent)]',
          active ? 'opacity-70' : 'opacity-0 group-hover:opacity-70'
        )}
      >
        <X className="size-3" aria-hidden="true" />
      </span>
    </div>
  )
}

/** «Discard input?» under the header, while Cmd/Ctrl+W waits. */
export function IssueTabConfirm({ cwd }: { cwd: string }) {
  const { t } = useTranslation()
  const confirm = useIssueTabsStore(s => s.confirmClose)
  if (confirm === null || confirm.repo !== cwd) return null
  const id = confirm.id
  const done = () => useIssueTabsStore.getState().setConfirmClose(null)
  return (
    <div
      role="alert"
      data-testid="issue-tab-confirm"
      className="flex items-center gap-2 border-b border-[color:var(--border)] bg-[color:var(--card)] px-4 py-1.5 text-xs"
    >
      <span className="min-w-0 flex-1">
        {t('issueTabs.discardQuestion', { id })}
      </span>
      <button
        type="button"
        data-testid="issue-tab-discard"
        className="rounded-[var(--radius)] px-2 py-0.5 text-[color:var(--destructive)] hover:bg-[color:var(--sidebar-accent)]"
        onClick={() => {
          done()
          closeIssueTab(cwd, id)
        }}
      >
        {t('issueTabs.discard')}
      </button>
      <button
        type="button"
        className="rounded-[var(--radius)] px-2 py-0.5 hover:bg-[color:var(--sidebar-accent)]"
        onClick={done}
      >
        {t('beads.common.cancel')}
      </button>
    </div>
  )
}

export function IssueTabBar({ cwd, issueId, titleId }: IssueTabBarProps) {
  const { t } = useTranslation()
  const tabs = useIssueTabsStore(s => tabsOf(s, cwd).tabs)
  return (
    <div className="flex min-w-0 flex-1 flex-col self-end">
      <h2 id={titleId} className="sr-only">
        {t('beads.issueDetail.title')}
      </h2>
      <div
        role="tablist"
        aria-label={t('issueTabs.label')}
        data-testid="issue-tab-bar"
        className="flex min-w-0 items-end gap-0.5 overflow-x-auto [scrollbar-width:none]"
      >
        {tabs.map(tab => (
          <TabButton
            key={`tab-${tab.id}`}
            cwd={cwd}
            tab={tab}
            active={tab.id === issueId}
          />
        ))}
      </div>
    </div>
  )
}
