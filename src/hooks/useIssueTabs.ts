/**
 * Issue tabs wiring (Tempo-01 package 7): keeps `issue-tabs-store`
 * in step with the open issue and owns the tab keys and clicks.
 *
 * - Each issue shown in the detail lands in the preview tab (`show`).
 * - Editing it (a write in flight, or typing in the detail), a double
 *   click or Cmd/Ctrl+Enter fix the tab; Cmd/Ctrl+click and a middle
 *   click on a row open a fixed tab in the background.
 * - Ctrl+Tab / Ctrl+Shift+Tab, Cmd/Ctrl+W, Cmd/Ctrl+Shift+T and
 *   Cmd/Ctrl+1…9 move between, close and reopen tabs.
 * - A tab whose issue was deleted closes with a short notice.
 */
import { useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import {
  detailRoot,
  hasDraft,
  noteFocus,
  focusedField,
  settleDraft,
} from '@/lib/detail-draft'
import {
  getWorkspaceRow,
  useWorkspacePending,
  useWorkspaceRows,
} from '@/lib/workspace-rows'
import { tabsOf, useIssueTabsStore } from '@/store/issue-tabs-store'
import { useWorkspaceStore } from '@/store/workspace-store'

/** Close the tab of `id`; the detail moves to the next tab or closes. */
export function closeIssueTab(repo: string, id: string): void {
  const next = useIssueTabsStore.getState().close(repo, id)
  const workspace = useWorkspaceStore.getState()
  if (workspace.repoPath !== repo || workspace.selectedIssueId !== id) return
  if (next !== null) {
    workspace.openIssue(next)
  } else {
    workspace.closeIssue()
    useWorkspaceStore.setState({ lastIssueId: null })
  }
}

/**
 * Close a tab, asking first when it is the open one and the detail
 * holds input (Cmd/Ctrl+W, ×, middle click).
 */
export function requestCloseIssueTab(repo: string, id: string): void {
  const workspace = useWorkspaceStore.getState()
  const open = workspace.repoPath === repo && workspace.selectedIssueId === id
  if (open && hasDraft(detailRoot())) {
    useIssueTabsStore.getState().setConfirmClose({ repo, id })
    return
  }
  closeIssueTab(repo, id)
}

function rowIdAt(target: EventTarget | null): string | null {
  if (!(target instanceof Element)) return null
  if (target.closest('input, select, textarea, [data-issue-tab]') !== null) {
    return null
  }
  const row = target.closest<HTMLElement>(
    '[data-issue-id], [data-kbd-nav="row"][data-row-id]'
  )
  return row?.dataset.issueId ?? row?.dataset.rowId ?? null
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  return ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)
}

/** The selection, the clicks and the keys. Mount once per window. */
export function useIssueTabs(): void {
  useEffect(() => {
    const showSelected = () => {
      const { repoPath, selectedIssueId } = useWorkspaceStore.getState()
      if (repoPath !== null && selectedIssueId !== null) {
        useIssueTabsStore.getState().show(repoPath, selectedIssueId)
      }
    }
    // After a restart or a switch, Cmd/Ctrl+. brings back the tab
    // shown last in that workspace.
    const restoreLast = () => {
      const { repoPath, lastIssueId } = useWorkspaceStore.getState()
      if (repoPath === null || lastIssueId !== null) return
      const active = tabsOf(useIssueTabsStore.getState(), repoPath).active
      if (active !== null) useWorkspaceStore.setState({ lastIssueId: active })
    }
    showSelected()
    restoreLast()
    const unsubscribe = useWorkspaceStore.subscribe((state, prev) => {
      if (state.selectedIssueId !== prev.selectedIssueId) showSelected()
      if (state.repoPath !== prev.repoPath) restoreLast()
    })

    const tabs = () => {
      const repo = useWorkspaceStore.getState().repoPath
      return repo === null
        ? null
        : { repo, ...tabsOf(useIssueTabsStore.getState(), repo) }
    }
    const inBackground = (event: MouseEvent) => {
      const id = rowIdAt(event.target)
      const repo = useWorkspaceStore.getState().repoPath
      if (id === null || repo === null) return
      event.preventDefault()
      event.stopPropagation()
      useIssueTabsStore.getState().openInBackground(repo, id)
    }
    const onClick = (event: MouseEvent) => {
      if (event.button === 0 && (event.metaKey || event.ctrlKey)) {
        inBackground(event)
      }
    }
    const onAuxClick = (event: MouseEvent) => {
      if (event.button === 1) inBackground(event)
    }
    // A middle press would start autoscroll on Windows.
    const onMouseDown = (event: MouseEvent) => {
      if (event.button === 1 && rowIdAt(event.target) !== null) {
        event.preventDefault()
      }
    }
    const onDoubleClick = (event: MouseEvent) => {
      const id = rowIdAt(event.target)
      const repo = useWorkspaceStore.getState().repoPath
      if (id !== null && repo !== null)
        useIssueTabsStore.getState().pin(repo, id)
    }
    const onFocusIn = (event: FocusEvent) => {
      if (detailRoot()?.contains(event.target as Node)) noteFocus(event.target)
    }
    const onInput = (event: Event) => {
      if (!detailRoot()?.contains(event.target as Node)) return
      const { repoPath, selectedIssueId } = useWorkspaceStore.getState()
      if (repoPath !== null && selectedIssueId !== null) {
        useIssueTabsStore.getState().pin(repoPath, selectedIssueId)
      }
    }

    const onKeyDown = (event: KeyboardEvent) => {
      const current = tabs()
      if (current === null) return
      const workspace = useWorkspaceStore.getState()
      const open = workspace.selectedIssueId
      if (
        event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        event.key === 'Tab'
      ) {
        if (current.tabs.length === 0) return
        event.preventDefault()
        const at = current.tabs.findIndex(
          tab => tab.id === (open ?? current.active)
        )
        const step = event.shiftKey ? -1 : 1
        const next = current.tabs.at((at + step) % current.tabs.length)
        if (next !== undefined) workspace.openIssue(next.id)
        return
      }
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return
      const key = event.key.toLowerCase()
      if (key === 'w' && !event.shiftKey) {
        if (open === null) return
        event.preventDefault()
        requestCloseIssueTab(current.repo, open)
        return
      }
      if (key === 't' && event.shiftKey) {
        event.preventDefault()
        const id = useIssueTabsStore.getState().takeClosed(current.repo)
        if (id === null) return
        useIssueTabsStore.getState().pin(current.repo, id)
        workspace.openIssue(id)
        return
      }
      if (key === 'enter' && !event.shiftKey) {
        if (isTypingTarget(event.target)) return
        const id = open ?? workspace.selectedRowId
        if (id === null) return
        event.preventDefault()
        useIssueTabsStore.getState().pin(current.repo, id)
        if (open === null) workspace.openIssue(id)
        return
      }
      const digit = /^Digit([1-9])$/.exec(event.code)?.[1]
      if (digit !== undefined && !event.shiftKey) {
        if (current.tabs.length === 0) return
        event.preventDefault()
        // Like a browser: 9 is the last tab.
        const n = Number(digit)
        const tab = n === 9 ? current.tabs.at(-1) : current.tabs[n - 1]
        if (tab !== undefined) workspace.openIssue(tab.id)
      }
    }

    document.addEventListener('click', onClick, true)
    document.addEventListener('auxclick', onAuxClick, true)
    document.addEventListener('mousedown', onMouseDown, true)
    document.addEventListener('dblclick', onDoubleClick, true)
    document.addEventListener('focusin', onFocusIn, true)
    document.addEventListener('input', onInput, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      unsubscribe()
      document.removeEventListener('click', onClick, true)
      document.removeEventListener('auxclick', onAuxClick, true)
      document.removeEventListener('mousedown', onMouseDown, true)
      document.removeEventListener('dblclick', onDoubleClick, true)
      document.removeEventListener('focusin', onFocusIn, true)
      document.removeEventListener('input', onInput, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [])
}

/**
 * The rows of `cwd` against its tabs: a write in flight on the open
 * issue fixes its tab, a landed write settles the detail's input, and
 * a tab whose issue was seen and is gone now closes.
 */
export function useIssueTabsRows(cwd: string): void {
  const { t } = useTranslation()
  const snapshot = useWorkspaceRows(cwd)
  const pending = useWorkspacePending(cwd)
  const selectedIssueId = useWorkspaceStore(s => s.selectedIssueId)
  // Only ids seen in the rows can be gone: gates and other issues
  // `bd list` leaves out never are.
  const seen = useRef(new Set<string>())
  const wasPending = useRef(false)
  // The field a write in flight saves: only its input is settled.
  const saving = useRef<Element | null>(null)
  // Tabs opened after the rows loaded must be seen too.
  const tabs = useIssueTabsStore(s => tabsOf(s, cwd).tabs)

  useEffect(() => {
    if (selectedIssueId === null) return
    const now = pending.has(selectedIssueId)
    if (now) {
      if (!wasPending.current) saving.current = focusedField(detailRoot())
      useIssueTabsStore.getState().pin(cwd, selectedIssueId)
    } else if (wasPending.current) {
      settleDraft(saving.current)
      saving.current = null
    }
    wasPending.current = now
  }, [cwd, pending, selectedIssueId])

  useEffect(() => {
    // The start cache is no proof: wait for a real read.
    if (!snapshot.loaded || snapshot.cachedAt !== null) return
    const exists = (id: string) =>
      getWorkspaceRow(cwd, id) !== undefined || snapshot.pending.has(id)
    for (const tab of tabs) if (exists(tab.id)) seen.current.add(tab.id)
    const gone = useIssueTabsStore
      .getState()
      .prune(cwd, id => !seen.current.has(id) || exists(id))
    for (const id of gone) {
      seen.current.delete(id)
      toast.info(t('issueTabs.deleted', { id }))
      const workspace = useWorkspaceStore.getState()
      if (workspace.repoPath === cwd && workspace.selectedIssueId === id) {
        const next = tabsOf(useIssueTabsStore.getState(), cwd).tabs[0]
        if (next === undefined) workspace.closeIssue()
        else workspace.openIssue(next.id)
      }
    }
  }, [cwd, snapshot, tabs, t])
}
