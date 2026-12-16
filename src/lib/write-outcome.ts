/**
 * Writes whose outcome is unknown (Collier-Native-01 C06).
 *
 * Rust reports `WriteUnclear` when a write ran but gave no usable
 * answer (a timeout, an unreadable success answer): it may have
 * committed. Such a write is never retried (mutations use `retry: 0`);
 * instead Collier reconciles the workspace, so the screen shows what
 * bd actually holds, and offers to do it again.
 */
import type { QueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import i18n from '@/i18n/config'
import type { BdError } from '@/lib/bindings'
import { commands } from '@/lib/tauri-bindings'
import { formatError } from '@/lib/error-format'
import { isUnfilteredList } from '@/lib/watcher-batch'

type WriteUnclear = Extract<BdError, { type: 'WriteUnclear' }>

export function isUnclearWrite(err: unknown): err is WriteUnclear {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { type?: unknown }).type === 'WriteUnclear'
  )
}

/**
 * Read `cwd` again: one watcher read and a refetch of the workspace's
 * other views. The watcher (and the edit's confirmed read) patch only
 * the unfiltered dataset; filtered lists refetch, since an optimistic
 * value that never committed differs from no baseline and so gets no
 * corrective batch. Without a watcher every view refetches.
 */
export async function reconcileWorkspace(
  queryClient: QueryClient,
  cwd: string
): Promise<void> {
  const watched = await Promise.resolve()
    .then(() => commands.watcherRefresh(cwd))
    .catch(() => false)
  await queryClient.invalidateQueries({
    queryKey: ['beads'],
    predicate: ({ queryKey }) =>
      queryKey[2] === cwd &&
      (!watched || queryKey[1] !== 'list' || !isUnfilteredList(queryKey)),
  })
}

/**
 * Global mutation error hook: an unclear write reconciles its
 * workspace and says so, with a button to check again.
 */
export function handleUnclearWrite(
  queryClient: QueryClient,
  err: unknown
): void {
  if (!isUnclearWrite(err)) return
  const cwd = err.repo_path
  void reconcileWorkspace(queryClient, cwd)
  toast.warning(formatError(err), {
    action: {
      label: i18n.t('errors.writeUnclear.reconcile'),
      onClick: () => void reconcileWorkspace(queryClient, cwd),
    },
  })
}
