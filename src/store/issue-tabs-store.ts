/**
 * Issue tabs (Tempo-01 package 7, Collier-3jg.10): the issues open
 * in the detail's header, per workspace, kept across restarts.
 *
 * - One preview tab (shown in italics): a click or j/k shows an issue
 *   there and the next one replaces it, so browsing fills no tabs.
 * - A tab becomes fixed once the issue is edited, double-clicked or
 *   opened with Cmd/Ctrl+Enter. Cmd/Ctrl+click and a middle click
 *   open a fixed tab in the background.
 * - At most `MAX_FIXED_TABS` fixed tabs: the next one closes the one
 *   used least recently, never the active one (only the active tab
 *   can hold unsaved input, because only it is mounted).
 *
 * The open issue itself stays `selectedIssueId` in the workspace
 * store; `useIssueTabs` turns each change of it into `show`. These
 * actions never touch the workspace store.
 */
import { create } from 'zustand'
import { devtools, persist } from 'zustand/middleware'

export const MAX_FIXED_TABS = 12
/** Closed tabs Cmd/Ctrl+Shift+T can bring back. */
const MAX_CLOSED = 20

export interface IssueTab {
  id: string
  /** The preview tab: replaced by the next issue shown. */
  preview: boolean
  /** Last shown, for closing the least recently used fixed tab. */
  usedAt: number
}

export interface WorkspaceTabs {
  tabs: IssueTab[]
  /** The tab shown last; brought back after a restart by Cmd/Ctrl+. */
  active: string | null
  /** Closed ids, the newest last. */
  closed: string[]
}

const EMPTY: WorkspaceTabs = { tabs: [], active: null, closed: [] }

interface IssueTabsState {
  byWorkspace: Record<string, WorkspaceTabs>
  /** A tab waiting for «discard input?» before it closes. Runtime only. */
  confirmClose: { repo: string; id: string } | null

  /** Show `id`: its tab if there is one, else the preview tab. */
  show: (repo: string, id: string) => void
  /** Make `id` a fixed tab (adds it when it has none). */
  pin: (repo: string, id: string) => void
  /** Add `id` as a fixed tab without showing it. */
  openInBackground: (repo: string, id: string) => void
  /** Remove the tab of `id`. Returns the id to show instead, if any. */
  close: (repo: string, id: string) => string | null
  /** Take the newest closed id that has no tab. */
  takeClosed: (repo: string) => string | null
  /** An issue got a new id: its tab moves along. */
  rename: (repo: string, from: string, to: string) => void
  /** Drop the tabs of issues that no longer exist. Returns their ids. */
  prune: (repo: string, exists: (id: string) => boolean) => string[]
  setConfirmClose: (target: { repo: string; id: string } | null) => void
}

/** The tabs of `repo`, or an empty set. */
export function tabsOf(
  state: Pick<IssueTabsState, 'byWorkspace'>,
  repo: string | null
): WorkspaceTabs {
  return repo === null ? EMPTY : (state.byWorkspace[repo] ?? EMPTY)
}

/** Close the least recently used fixed tabs above the limit. */
function capFixed(tabs: IssueTab[], keep: string | null): IssueTab[] {
  let out = tabs
  for (;;) {
    const fixed = out.filter(tab => !tab.preview)
    if (fixed.length <= MAX_FIXED_TABS) return out
    const candidates = fixed.filter(tab => tab.id !== keep)
    const oldest = candidates.reduce((a, b) => (b.usedAt < a.usedAt ? b : a))
    out = out.filter(tab => tab.id !== oldest.id)
  }
}

function pushClosed(closed: string[], id: string): string[] {
  return [...closed.filter(c => c !== id), id].slice(-MAX_CLOSED)
}

export const useIssueTabsStore = create<IssueTabsState>()(
  devtools(
    persist(
      (set, get) => {
        const update = (
          repo: string,
          change: (current: WorkspaceTabs) => WorkspaceTabs
        ) =>
          set(state => ({
            byWorkspace: {
              ...state.byWorkspace,
              [repo]: change(tabsOf(state, repo)),
            },
          }))

        return {
          byWorkspace: {},
          confirmClose: null,

          show: (repo, id) =>
            update(repo, current => {
              const now = Date.now()
              if (current.tabs.some(tab => tab.id === id)) {
                return {
                  ...current,
                  active: id,
                  tabs: current.tabs.map(tab =>
                    tab.id === id ? { ...tab, usedAt: now } : tab
                  ),
                }
              }
              const fresh: IssueTab = { id, preview: true, usedAt: now }
              const hasPreview = current.tabs.some(tab => tab.preview)
              return {
                ...current,
                active: id,
                tabs: hasPreview
                  ? current.tabs.map(tab => (tab.preview ? fresh : tab))
                  : [...current.tabs, fresh],
              }
            }),

          pin: (repo, id) =>
            update(repo, current => {
              const found = current.tabs.find(tab => tab.id === id)
              if (found !== undefined && !found.preview) return current
              const tabs =
                found === undefined
                  ? [
                      ...current.tabs,
                      { id, preview: false, usedAt: Date.now() },
                    ]
                  : current.tabs.map(tab =>
                      tab.id === id ? { ...tab, preview: false } : tab
                    )
              return { ...current, tabs: capFixed(tabs, current.active ?? id) }
            }),

          openInBackground: (repo, id) => {
            const current = tabsOf(get(), repo)
            if (current.tabs.some(tab => tab.id === id && !tab.preview)) return
            get().pin(repo, id)
          },

          close: (repo, id) => {
            const current = tabsOf(get(), repo)
            const index = current.tabs.findIndex(tab => tab.id === id)
            if (index === -1) return null
            const tabs = current.tabs.filter(tab => tab.id !== id)
            const next =
              current.active === id
                ? (tabs[Math.min(index, tabs.length - 1)]?.id ?? null)
                : current.active
            update(repo, () => ({
              tabs,
              active: next,
              closed: pushClosed(current.closed, id),
            }))
            return current.active === id ? next : null
          },

          takeClosed: repo => {
            const current = tabsOf(get(), repo)
            const open = new Set(current.tabs.map(tab => tab.id))
            const closed = current.closed.filter(id => !open.has(id))
            const id = closed.at(-1) ?? null
            update(repo, () => ({ ...current, closed: closed.slice(0, -1) }))
            return id
          },

          rename: (repo, from, to) =>
            update(repo, current => ({
              tabs: current.tabs
                .filter(tab => tab.id !== to)
                .map(tab => (tab.id === from ? { ...tab, id: to } : tab)),
              active: current.active === from ? to : current.active,
              closed: current.closed.map(id => (id === from ? to : id)),
            })),

          prune: (repo, exists) => {
            const current = tabsOf(get(), repo)
            const gone = current.tabs
              .filter(tab => !exists(tab.id))
              .map(tab => tab.id)
            if (gone.length === 0) return gone
            const tabs = current.tabs.filter(tab => exists(tab.id))
            update(repo, () => ({
              tabs,
              active:
                current.active !== null && exists(current.active)
                  ? current.active
                  : null,
              closed: current.closed.filter(exists),
            }))
            return gone
          },

          setConfirmClose: target => set({ confirmClose: target }),
        }
      },
      {
        name: 'collier-issue-tabs',
        version: 1,
        partialize: state => ({ byWorkspace: state.byWorkspace }),
      }
    ),
    { name: 'issue-tabs-store' }
  )
)
