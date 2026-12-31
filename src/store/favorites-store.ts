/**
 * Favourites (Work-01 D, Collier-3jg.12): issues the user starred,
 * per workspace, newest first. A local setting in localStorage
 * (`collier-favorites`), never bd state.
 */
import { create } from 'zustand'
import { devtools, persist } from 'zustand/middleware'

interface FavoritesState {
  byRepo: Record<string, string[]>
  /** Star or unstar `id` in `repo`; returns whether it is starred now. */
  toggle: (repo: string, id: string) => boolean
}

export const useFavoritesStore = create<FavoritesState>()(
  devtools(
    persist(
      (set, get) => ({
        byRepo: {},
        toggle: (repo, id) => {
          const current = get().byRepo[repo] ?? []
          const starred = !current.includes(id)
          set(
            state => ({
              byRepo: {
                ...state.byRepo,
                [repo]: starred
                  ? [id, ...current]
                  : current.filter(other => other !== id),
              },
            }),
            false,
            'toggleFavorite'
          )
          return starred
        },
      }),
      { name: 'collier-favorites', version: 1 }
    ),
    { name: 'favorites-store' }
  )
)

const NONE: string[] = []

/** The starred ids of `repo` (stable empty array when there are none). */
export function useFavorites(repo: string | null): string[] {
  return useFavoritesStore(s =>
    repo === null ? NONE : (s.byRepo[repo] ?? NONE)
  )
}

/** Whether `id` is starred in `repo`. */
export function useIsFavorite(repo: string | null, id: string): boolean {
  return useFavoritesStore(
    s => repo !== null && (s.byRepo[repo]?.includes(id) ?? false)
  )
}
