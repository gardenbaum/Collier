/**
 * useIssueFieldUpdate — the optimistic mutation hook for
 * `commands.bdUpdate`, shared by every inline edit of an issue
 * (status / priority / assignee / description / schedule, the board).
 *
 * The list and the detail are updated in two different ways:
 *
 *   - **List rows** belong to Rust. The hook computes the row the
 *     user should see (`applyToRow` on the row in the rows store) and
 *     passes it to `bdUpdate`. Rust sends it as a watcher batch at
 *     once, keeps it over every later read until the write is
 *     confirmed, shows bd's answer when it arrives and gives the
 *     confirmed row back when bd refuses the write. The hook never
 *     writes, defers or rolls back a list row.
 *   - **The detail** (`['beads', 'show', cwd, id]`) is a query of its
 *     own. The hook patches it optimistically, puts the previous
 *     detail back when bd refuses the write, takes bd's answer on
 *     success and rereads it once the write settled.
 *
 * Two edits of one issue can finish out of order. Each write takes a
 * sequence number per issue; only the newest write's answer goes
 * into the detail. While writes to an issue run, the next optimistic
 * row builds on the last one sent, so a second edit doesn't show the
 * first field's old value.
 *
 * A write with an unclear outcome (a timeout) may have committed:
 * the optimistic detail stays, Rust keeps the row until the next
 * read settles it, and the global handler (`write-outcome`) reports
 * it and reads the workspace again.
 *
 * Callers supply these functions so the hook stays domain-agnostic:
 *
 *   - `buildInput(value)` — the minimal `UpdateInput`. Only the
 *     field the user changed: bd writes a history entry per field.
 *   - `applyToIssue(issue, value)` — the same change on the cached
 *     detail (`Issue`).
 *   - `applyToRow(row, value)` (optional) — the same change on a
 *     list row (`IssueRow`). A row has no long texts and no
 *     dependency arrays, so a write to one of those leaves it out
 *     and the list shows no optimistic value.
 *
 * bd 1.5 refuses to reassign another actor's live claim
 * (`ClaimHeld`). The toast then offers **Take over**, which sends the
 * same change again with `takeOver` (`bd update --force`).
 *
 * These functions are passed fresh on every render. The React
 * Compiler memoises the mutation hook, so callers don't wrap them.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { commands, type IssueRow } from '@/lib/tauri-bindings'
import type { Issue, UpdateInput } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { isUnclearWrite } from '@/lib/write-outcome'
import { formatError } from '@/lib/error-format'
import i18n from '@/i18n/config'
import {
  getWorkspaceRow,
  hasWorkspaceRows,
  rowsLoaderKey,
  rowsMark,
} from '@/lib/workspace-rows'

function isClaimHeld(
  err: unknown
): err is { type: 'ClaimHeld'; id: string; holder: string } {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { type?: unknown }).type === 'ClaimHeld'
  )
}

/** The writes to one issue that have not settled. */
interface IssueWrites {
  /** Sequence number of the newest write. */
  latest: number
  /** Writes started and not settled. */
  inFlight: number
  /** The optimistic row of the newest write that sent one. */
  row: IssueRow | null
}

/** Per issue, only while a write to it runs. */
const writes = new Map<string, IssueWrites>()
let counter = 0

const keyOf = (cwd: string, id: string) => `${cwd}\u0000${id}`

/** Register a write to `id`; returns its sequence number. */
function beginWrite(cwd: string, id: string): number {
  counter += 1
  const key = keyOf(cwd, id)
  const state = writes.get(key)
  writes.set(key, {
    latest: counter,
    inFlight: (state?.inFlight ?? 0) + 1,
    row: state?.row ?? null,
  })
  return counter
}

/** A write to `id` settled; the issue is forgotten with its last one. */
function endWrite(cwd: string, id: string): void {
  const key = keyOf(cwd, id)
  const state = writes.get(key)
  if (state === undefined) return
  state.inFlight -= 1
  if (state.inFlight <= 0) writes.delete(key)
}

/** @internal Test helper: issues with a write that has not settled. */
export function writesInFlight(): number {
  return writes.size
}

/**
 * Returned from `onMutate` and replayed in `onError` to roll back
 * the optimistic detail.
 */
export interface IssueFieldUpdateContext {
  /** The cached detail before and after the optimistic patch, when
   *  one was cached. */
  detail: { before: Issue; optimistic: Issue } | null
  /** Sequence number of this write. */
  seq: number
}

/**
 * Whether two cached details hold the same data. TanStack's
 * structural sharing copies changed objects on write, so object
 * identity can't tell whether the cache still holds our optimistic
 * detail. Issues are plain JSON from bd, so comparing their
 * serialised form is exact.
 */
function sameIssue(a: Issue, b: Issue): boolean {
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
   *  list row (`IssueRow`). Leave it out when the write changes
   *  nothing a row carries (the long texts): the list then shows
   *  no optimistic value. */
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

  const showKey = (id: string) => ['beads', 'show', cwd, id]

  const takeOver = async (
    writeCwd: string,
    id: string,
    input: UpdateInput
  ): Promise<void> => {
    const result = await commands.bdUpdate(writeCwd, id, input, null)
    if (result.status === 'error') {
      toast.error(formatError(result.error, errorFallback))
      return
    }
    queryClient.setQueryData<Issue>(
      ['beads', 'show', writeCwd, id],
      result.data
    )
    void queryClient.invalidateQueries({ queryKey: ['beads'] })
  }

  const mutation = useMutation<Issue, unknown, V, IssueFieldUpdateContext>({
    mutationFn: async (value: V) => {
      const id = idOf(value)
      const state = writes.get(keyOf(cwd, id))
      // The row to show meanwhile: the change on top of the last row
      // sent for this issue, or of the row the list holds.
      const current = state?.row ?? getWorkspaceRow(cwd, id)
      const optimistic =
        applyToRow !== undefined && current !== undefined
          ? applyToRow(current, value)
          : null
      if (state !== undefined && optimistic !== null) state.row = optimistic
      const result = await commands.bdUpdate(
        cwd,
        id,
        buildInput(value),
        optimistic
      )
      if (result.status === 'ok') return result.data
      throw result.error
    },
    onMutate: async (value: V) => {
      const id = idOf(value)
      const seq = beginWrite(cwd, id)
      // A detail read still in flight would overwrite the patch.
      await queryClient.cancelQueries({ queryKey: showKey(id) })
      const before = queryClient.getQueryData<Issue>(showKey(id))
      if (before === undefined) return { detail: null, seq }
      const optimistic = applyToIssue(before, value)
      queryClient.setQueryData<Issue>(showKey(id), optimistic)
      return { detail: { before, optimistic }, seq }
    },
    onError: (err, value, context) => {
      // An unclear write may have committed: keep the optimistic
      // detail until it is reread, and leave the message to the
      // global handler (`write-outcome`).
      if (isUnclearWrite(err)) {
        logger.warn(errorLogMessage, { err })
        return
      }
      // Put the previous detail back, but only where the cache still
      // holds our optimistic one. If a reread or a later edit
      // replaced it meanwhile, that newer value stays.
      const key = showKey(idOf(value))
      const detail = context?.detail ?? null
      const current = queryClient.getQueryData<Issue>(key)
      if (detail !== null && current && sameIssue(current, detail.optimistic)) {
        queryClient.setQueryData<Issue>(key, detail.before)
      }
      logger.error(errorLogMessage, { err })
      if (isClaimHeld(err)) {
        // The retry is bound to this write's workspace, issue and
        // input, not to the hook: the view may show another issue by
        // the time the person clicks.
        const id = idOf(value)
        const input = { ...buildInput(value), takeOver: true }
        const writeCwd = cwd
        toast.error(formatError(err, errorFallback), {
          action: {
            label: i18n.t('beads.common.takeOver'),
            onClick: () => {
              void takeOver(writeCwd, id, input)
            },
          },
        })
        return
      }
      toast.error(formatError(err, errorFallback))
    },
    onSuccess: (updated, _value, context) => {
      // A later edit of the same issue wins over this answer.
      if (writes.get(keyOf(cwd, updated.id))?.latest !== context.seq) return
      // The watcher reported the issue deleted meanwhile: it stays so.
      if (
        hasWorkspaceRows(cwd) &&
        getWorkspaceRow(cwd, updated.id) === undefined
      ) {
        return
      }
      queryClient.setQueryData<Issue>(showKey(updated.id), updated)
    },
    onSettled: (_data, _error, value) => {
      const id = idOf(value)
      endWrite(cwd, id)
      // The detail carries more than `bd update` returns (comments,
      // dependency details), so reread it after every write.
      void queryClient.invalidateQueries({ queryKey: showKey(id) })
      // Without a watcher no batch brings the row: load the list again.
      if (rowsMark(cwd) === 0) {
        void queryClient.invalidateQueries({
          queryKey: rowsLoaderKey(cwd),
          exact: true,
        })
      }
    },
  })
  return mutation
}
