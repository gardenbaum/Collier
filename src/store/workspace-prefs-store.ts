/**
 * Workspace preferences — a custom name, an emoji and the order of
 * the workspaces in the workspace rail. Purely presentational and
 * local to this machine (localStorage `collier-workspace-prefs`);
 * bd and the recent-repos list are not touched.
 */
import { create } from 'zustand'
import { devtools, persist } from 'zustand/middleware'

export interface WorkspacePref {
  /** Shown instead of the folder name. */
  name?: string
  /** Shown instead of the folder initials. */
  emoji?: string
}

interface WorkspacePrefsState {
  byPath: Record<string, WorkspacePref>
  /** Paths in the user's order; unknown paths follow in list order. */
  order: string[]
  setPref: (path: string, pref: WorkspacePref) => void
  /** Move `path` one step up (-1) or down (+1) within `visible`. */
  move: (path: string, step: -1 | 1, visible: readonly string[]) => void
}

/** Drop empty fields so a cleared name falls back to the folder name. */
function clean(pref: WorkspacePref): WorkspacePref {
  const out: WorkspacePref = {}
  const name = pref.name?.trim()
  const emoji = pref.emoji?.trim()
  if (name) out.name = name
  if (emoji) out.emoji = emoji
  return out
}

export const useWorkspacePrefsStore = create<WorkspacePrefsState>()(
  devtools(
    persist(
      set => ({
        byPath: {},
        order: [],
        setPref: (path, pref) =>
          set(
            state => ({ byPath: { ...state.byPath, [path]: clean(pref) } }),
            false,
            'setPref'
          ),
        move: (path, step, visible) =>
          set(
            state => {
              const ordered = orderPaths(visible, state.order)
              const from = ordered.indexOf(path)
              const to = from + step
              if (from === -1 || to < 0 || to >= ordered.length) return state
              const next = ordered.slice()
              next.splice(from, 1)
              next.splice(to, 0, path)
              return { order: next }
            },
            false,
            'move'
          ),
      }),
      { name: 'collier-workspace-prefs', version: 1 }
    ),
    { name: 'workspace-prefs-store' }
  )
)

/**
 * `paths` sorted by the saved `order`; paths without a saved
 * position keep their relative order after the known ones.
 */
export function orderPaths(
  paths: readonly string[],
  order: readonly string[]
): string[] {
  const rank = new Map(order.map((p, i) => [p, i]))
  return paths
    .map((p, i) => ({ p, i, r: rank.get(p) ?? Number.POSITIVE_INFINITY }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map(x => x.p)
}

/** Initials of a folder name for the rail ("my-app" → "MA"). */
export function initials(name: string): string {
  const parts = name.split(/[\s._-]+/).filter(Boolean)
  const letters =
    parts.length >= 2
      ? `${parts[0]?.[0] ?? ''}${parts[1]?.[0] ?? ''}`
      : name.slice(0, 2)
  return letters.toUpperCase()
}
