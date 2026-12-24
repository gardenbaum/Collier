/**
 * useIssueFieldUpdate — generic optimistic-update mutation hook
 * for `commands.bdUpdate`. Single source of truth for the
 * "patch every cached list variant + the show slot, revert on
 * error, reconcile on success" pattern shared by every inline
 * edit cell on an issue row (status / priority / assignee /
 * description).
 *
 * Both `InlineIssueEdit` (the hover-to-edit overlay selects) and
 * `InlineDescriptionEdit` (the click-to-edit textarea) used to
 * define their own `useMutation` with this exact lifecycle. Four
 * jscpd-reported clone pairs (29L/183T + 18L/75T + 14L/109T +
 * 23L/97T) collapsed to one hook after the extraction.
 *
 * ponytail: optimistic-update strategy. The issue list view
 * keys its query as `['beads', 'list', cwd, filters]` — the
 * `filters` segment carries the active sidebar selection, so a
 * query exists for EVERY (status, priority, type, label,
 * assignee) combination the user has visited, not just one
 * cache slot. Patching only `['beads', 'list', cwd]` (no
 * filters) leaves the rendered list stale until the watcher
 * tick reconciles, which is exactly what the r3-inline-edit E2E
 * observed as "row X status never updated to open
 * optimistically". We instead walk every list cache variant for
 * this cwd and patch each one in place. The detail drawer
 * (`['beads', 'show', cwd, issueId]`) is single-keyed, so it
 * patches as before.
 *
 * While the write is in flight, `useBeadsRealtimeSync` holds back
 * watcher rows for this issue. On mutation error, we put back only
 * this issue's previous row, and only where our optimistic row is
 * still in the cache, then toast a message via `formatError`.
 * `onSettled` rereads the show slot and, after an error or a held-back
 * watcher row, takes the issue from a confirmed watcher read
 * (`watcherConfirm`, Collier-Native-01 B05).
 *
 * Callers supply these functions so the generic hook stays
 * domain-agnostic:
 *
 *   - `buildInput(value)` — translate the typed payload into a
 *     minimal `UpdateInput`. The "minimal" part matters: sending
 *     the full struct would cause the CLI to write a no-op
 *     history entry for every unchanged field.
 *
 *   - `applyToIssue(issue, value)` — translate the typed
 *     payload into the matching field on the cached detail
 *     (`Issue`, the show slot). The `Issue` and `UpdateInput`
 *     shapes are not symmetric, so the caller owns the rename.
 *
 *   - `applyToRow(row, value)` (optional) — the same for a cached
 *     list row (`IssueRow`). A row has no long texts and no
 *     dependency arrays, so a write to one of those leaves it out
 *     and the lists get no optimistic patch.
 *
 * These functions are passed fresh on every render. The React
 * Compiler memoises the mutation hook for us, so callers don't
 * need to wrap them in `useCallback` / `useMemo`.
 *
 * State onion (per AGENTS.md):
 *   - Optimistic cache patch → TanStack Query `queryClient`
 *   - `bd update` IPC call → TanStack Query `useMutation`
 *   - No Zustand needed.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { commands, type IssueRow } from '@/lib/tauri-bindings'
import type { Issue, UpdateInput } from '@/lib/bindings'
import { toIssueRow } from '@/lib/issue-row'
import { logger } from '@/lib/logger'
import { isUnclearWrite } from '@/lib/write-outcome'
import { formatError } from '@/lib/error-format'
import i18n from '@/i18n/config'
import {
  beginWrite,
  endWrite,
  isLatestWrite,
  wasDeleted,
} from '@/lib/issue-revisions'
import { confirmIssues } from '@/hooks/useBeadsRealtimeSync'

/**
 * One cache slot's entry for this issue: what it held before the
 * optimistic patch and what the patch wrote. A list slot holds the
 * issue's row, the show slot its detail.
 */
type Patched =
  | {
      slot: 'list'
      key: readonly unknown[]
      before: IssueRow
      optimistic: IssueRow
    }
  | {
      slot: 'show'
      key: readonly unknown[]
      before: Issue
      optimistic: Issue
    }

/**
 * Returned from `onMutate` and replayed in `onError` to roll back
 * the optimistic patch. Only this issue's row is kept per slot, not
 * whole lists: rolling back a list snapshot would also undo every
 * other issue that changed in between (a parallel edit, a watcher
 * patch).
 */
export interface IssueFieldUpdateContext {
  /** Every list variant (and the show slot) that held the issue,
   *  with the row before and after the optimistic patch. */
  patched: Patched[]
  /** Sequence number of this write (`issue-revisions`). */
  seq: number
}

/**
 * Whether two cached rows hold the same data. TanStack's structural
 * sharing copies changed objects on write, so object identity can't
 * tell whether the cache still holds our optimistic row. Issues are
 * plain JSON from bd, so comparing their serialised form is exact.
 */
function sameIssue<T extends IssueRow | Issue>(a: T, b: T): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

export interface UseIssueFieldUpdateArgs<V> {
  /** Repository root — passed to `commands.bdUpdate`. */
  cwd: string
  /** The id of the issue being mutated, or a function reading it
   *  from the payload (the board moves any card with one hook). */
  issueId: string | ((value: V) => string)
  /** Translate the typed payload into the minimal-diff
   *  `UpdateInput` that bd writes. Only the field the user just
   *  changed should be set; sending the full struct would
   *  trigger a no-op history entry per unchanged field. */
  buildInput: (value: V) => UpdateInput
  /** Translate the typed payload into the matching field on a
   *  cached list row (`IssueRow`). Leave it out when the write
   *  changes nothing a row carries (the long texts): the list
   *  caches then get no optimistic patch. */
  applyToRow?: (row: IssueRow, value: V) => IssueRow
  /** Translate the typed payload into the matching field on
   *  the cached detail (`Issue`, the show slot). Note the `Issue`
   *  and `UpdateInput` shapes are not symmetric, so the caller
   *  owns the rename. */
  applyToIssue: (issue: Issue, value: V) => Issue
  /** Optional override for the `logger.error` message on
   *  mutation error. Defaults to a generic phrase; callers
   *  that want a more diagnostic label (e.g. "description
   *  update failed") can set it. */
  errorLogMessage?: string
  /** Optional fallback string for the toast when `formatError`
   *  can't extract a human message. Defaults to the translated
   *  `beads.common.updateFailed`. */
  errorFallback?: string
}

/**
 * Generic TanStack mutation hook for `commands.bdUpdate` with
 * the standard optimistic-patch lifecycle. Returns the
 * `UseMutationResult` directly so callers can fire `.mutate`
 * (fire-and-forget), `.mutateAsync` (awaitable), or read
 * `isPending` / `isError` / `error` / `data`.
 */
export function useIssueFieldUpdate<V>({
  cwd,
  issueId,
  buildInput,
  applyToRow,
  applyToIssue,
  errorLogMessage = 'issue field update failed',
  errorFallback = i18n.t('beads.common.updateFailed'),
}: UseIssueFieldUpdateArgs<V>) {
  const queryClient = useQueryClient()
  const idOf = (value: V): string =>
    typeof issueId === 'function' ? issueId(value) : issueId

  return useMutation<Issue, unknown, V, IssueFieldUpdateContext>({
    mutationFn: async (value: V) => {
      const id = idOf(value)
      // ponytail: build a minimal UpdateInput — only the field
      // the user just edited. Sending the full struct would
      // cause the CLI to write a no-op history entry for every
      // unchanged field.
      const input = buildInput(value)
      const result = await commands.bdUpdate(cwd, id, input)
      if (result.status === 'ok') return result.data
      throw result.error
    },
    onMutate: async (value: V) => {
      const id = idOf(value)
      const seq = beginWrite(cwd, id)
      // ponytail: cancel any in-flight refetch for every list
      // variant for this cwd BEFORE we patch. Otherwise a stale
      // refetch from another filter combination could overwrite
      // our optimistic value between the patch and the cache
      // write. The detail drawer's query is single-keyed.
      await queryClient.cancelQueries({ queryKey: ['beads', 'list', cwd] })
      await queryClient.cancelQueries({
        queryKey: ['beads', 'show', cwd, id],
      })

      const patched: Patched[] = []
      // ponytail: the filter payloads differ across list variants
      // (status, priority, type, label, assignee), so every variant
      // that holds the issue gets the patch.
      if (applyToRow) {
        for (const [key, list] of queryClient.getQueriesData<IssueRow[]>({
          queryKey: ['beads', 'list', cwd],
        })) {
          const before = list?.find(i => i.id === id)
          if (!list || !before) continue
          const optimistic = applyToRow(before, value)
          queryClient.setQueryData<IssueRow[]>(
            key,
            list.map(i => (i === before ? optimistic : i))
          )
          patched.push({ slot: 'list', key, before, optimistic })
        }
      }

      const showKey = ['beads', 'show', cwd, id]
      const before = queryClient.getQueryData<Issue>(showKey)
      if (before) {
        const optimistic = applyToIssue(before, value)
        queryClient.setQueryData<Issue>(showKey, optimistic)
        patched.push({ slot: 'show', key: showKey, before, optimistic })
      }

      return { patched, seq }
    },
    onError: (err, _value, context) => {
      // An unclear write may have committed: keep the optimistic row
      // until the confirmed read settles it, and leave the message to
      // the global handler (`write-outcome`).
      if (isUnclearWrite(err)) {
        logger.warn(errorLogMessage, { err })
        return
      }
      // ponytail: put back this issue's previous row, but only where
      // the cache still holds our optimistic row. If a watcher event,
      // a refetch or a later edit replaced it meanwhile, that newer
      // value wins and stays.
      for (const entry of context?.patched ?? []) {
        if (entry.slot === 'show') {
          const current = queryClient.getQueryData<Issue>(entry.key)
          if (current && sameIssue(current, entry.optimistic)) {
            queryClient.setQueryData<Issue>(entry.key, entry.before)
          }
          continue
        }
        const { before, optimistic } = entry
        queryClient.setQueryData<IssueRow[]>(entry.key, list =>
          list?.map(i => (sameIssue(i, optimistic) ? before : i))
        )
      }
      logger.error(errorLogMessage, { err })
      toast.error(formatError(err, errorFallback))
    },
    onSuccess: (updated, _value, context) => {
      // Patch the list/show caches with the returned issue so the
      // UI is instantly correct. A later edit of the same issue wins
      // over this answer, and a row the watcher deleted meanwhile
      // stays deleted (`issue-revisions`). Watcher rows that arrived
      // during the edit are settled by a confirmed read afterwards.
      if (!isLatestWrite(cwd, updated.id, context.seq)) return
      if (wasDeleted(cwd, updated.id)) return
      // The answer is a detail; a list takes its row.
      const row = toIssueRow(updated)
      queryClient.setQueriesData<IssueRow[]>(
        { queryKey: ['beads', 'list', cwd] },
        prev => (prev ? prev.map(i => (i.id === row.id ? row : i)) : prev)
      )
      queryClient.setQueryData<Issue>(
        ['beads', 'show', cwd, updated.id],
        updated
      )
    },
    onSettled: async (_data, error, value) => {
      const id = idOf(value)
      // The show slot carries more than `bd update` returns (comments,
      // dependency details), so reread it after every write.
      void queryClient.invalidateQueries({
        queryKey: ['beads', 'show', cwd, id],
      })
      // The last write to this issue settled. If the watcher sent a
      // row meanwhile, or this write failed (it may still have
      // committed, e.g. after a timeout), take the row from a watcher
      // read that started after it. The write itself is never
      // repeated.
      if (!endWrite(cwd, id, error !== null)) return
      const confirmed = await confirmIssues(queryClient, cwd, [id])
      if (!confirmed) {
        void queryClient.invalidateQueries({
          queryKey: ['beads', 'list', cwd],
        })
      }
    },
  })
}
