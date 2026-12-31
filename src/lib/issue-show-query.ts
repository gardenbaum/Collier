/**
 * The detail's `bd show` query, shared by the detail view and the
 * pane's neighbour prefetch (Work-01 B).
 *
 * A switch between two issues renders twice when the target is not
 * cached: once with "Loading…", once with the answer. Each commit
 * costs a layout of the detail, so the pane prefetches the rows next
 * to the cursor and `j`/`k` land on cached data (one commit).
 *
 * It also seeds the Deps tab's cache: `bd_dep_list` runs the very
 * same `bd show <id> --json` and returns its `dependencies`, so
 * pushing them here spares DependencyListView its own subprocess
 * (Collier-40m). Seeding happens only from a real `bd show` result:
 * the `show` cache itself is also overwritten by the answers of
 * writes (inline edits, the drawer's actions), whose dependency
 * lists are not authoritative.
 */
import type { QueryClient } from '@tanstack/react-query'
import { commands } from '@/lib/tauri-bindings'

export const issueShowKey = (cwd: string, issueId: string) =>
  ['beads', 'show', cwd, issueId] as const

export function issueShowQuery(
  queryClient: QueryClient,
  cwd: string,
  issueId: string
) {
  return {
    queryKey: issueShowKey(cwd, issueId),
    queryFn: async () => {
      const result = await commands.bdShow(cwd, issueId)
      if (result.status === 'ok') {
        queryClient.setQueryData(
          ['beads', 'depList', cwd, issueId],
          // `?.`: the view renders a falsy issue as "no data", so
          // don't crash here.
          result.data?.dependencies ?? []
        )
        return result.data
      }
      throw result.error
    },
  }
}

/** Ids `radius` rows before and after `id` in `ids`, nearest first. */
export function neighbourIds(
  ids: readonly string[],
  id: string,
  radius: number
): string[] {
  const index = ids.indexOf(id)
  if (index === -1) return []
  const out: string[] = []
  for (let step = 1; step <= radius; step++) {
    const after = ids[index + step]
    const before = ids[index - step]
    if (after !== undefined) out.push(after)
    if (before !== undefined) out.push(before)
  }
  return out
}

/**
 * Pointer-over handler for a list body: while the detail is open,
 * prefetch the row under the pointer, so a click on a far row also
 * renders once. Rows carry `data-row-id`.
 */
export function prefetchRowUnderPointer(
  queryClient: QueryClient,
  cwd: string,
  detailOpen: boolean,
  target: EventTarget
): void {
  if (!detailOpen || !(target instanceof Element)) return
  const id = target.closest('[data-row-id]')?.getAttribute('data-row-id')
  if (!id) return
  void queryClient.prefetchQuery(issueShowQuery(queryClient, cwd, id))
}
