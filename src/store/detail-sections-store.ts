/**
 * Which sections of the issue detail are expanded (localStorage
 * `collier-detail-sections`). The detail shows all sections stacked
 * in one scroll area instead of tabs; the reader folds away the ones
 * they don't need and the choice holds for every issue and session.
 *
 * Description, dependencies and comments start open: they are what a
 * reader looks for first. History, origin and state start folded:
 * each costs its own `bd` call and is read less often.
 */
import { create } from 'zustand'
import { devtools, persist } from 'zustand/middleware'

export const DETAIL_SECTIONS = [
  'description',
  'deps',
  'comments',
  'history',
  'origin',
  'state',
] as const

export type DetailSection = (typeof DETAIL_SECTIONS)[number]

export const DEFAULT_OPEN_SECTIONS: Record<DetailSection, boolean> = {
  description: true,
  deps: true,
  comments: true,
  history: false,
  origin: false,
  state: false,
}

interface DetailSectionsState {
  open: Record<DetailSection, boolean>
  toggle: (section: DetailSection) => void
}

export const useDetailSectionsStore = create<DetailSectionsState>()(
  devtools(
    persist(
      set => ({
        open: { ...DEFAULT_OPEN_SECTIONS },
        toggle: section =>
          set(
            state => ({
              open: { ...state.open, [section]: !state.open[section] },
            }),
            false,
            'toggle'
          ),
      }),
      {
        name: 'collier-detail-sections',
        version: 1,
        // A section added later starts with its default, not undefined.
        merge: (persisted, current) => {
          const saved = (persisted as Partial<DetailSectionsState> | undefined)
            ?.open
          return {
            ...current,
            open: { ...DEFAULT_OPEN_SECTIONS, ...saved },
          }
        },
      }
    ),
    { name: 'detail-sections-store' }
  )
)
