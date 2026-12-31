/**
 * Exchange data with a workspace's Dolt remote (`bd sync`, `bd dolt
 * pull`, `bd dolt push`) and report the outcome.
 *
 * One entry point for the header sync button, the sync view and the
 * auto-sync timer. Runs are tracked in `useSyncStore`, so a second run
 * for the same repository is ignored while one is in flight (the Rust
 * side serialises runs as well).
 */
import type { QueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import i18n from '@/i18n/config'
import { commands } from '@/lib/tauri-bindings'
import type { SyncAction, SyncRemote } from '@/lib/bindings'
import { formatError } from '@/lib/error-format'
import { logger } from '@/lib/logger'
import {
  useSyncStore,
  type SyncErrorHint,
  type SyncRunRecord,
} from '@/store/sync-store'
import { useWorkspaceStore } from '@/store/workspace-store'

/** Query key of the cheap remotes list (outside the `beads` prefix:
 *  remotes change rarely and must not refetch on every data refresh). */
export const syncRemotesQueryKey = (cwd: string) =>
  ['sync-remotes', cwd] as const

/** Query key of the fresh-clone setup check (outside the `beads`
 *  prefix: it only changes when the setup panel runs bootstrap). */
export const setupPlanQueryKey = (cwd: string) =>
  ['workspace-setup', cwd] as const

/** Configured Dolt remotes of `cwd`, from the cache when fresh. Shared
 *  by `useSyncRemotes` and the sync commands. */
export function fetchSyncRemotes(
  client: QueryClient,
  cwd: string
): Promise<SyncRemote[]> {
  return client.fetchQuery({
    queryKey: syncRemotesQueryKey(cwd),
    queryFn: async () => {
      const result = await commands.bdSyncRemotes(cwd)
      if (result.status === 'ok') return result.data
      throw result.error
    },
    staleTime: SYNC_REMOTES_STALE_MS,
  })
}

/** How long a fetched remotes list counts as fresh. */
export const SYNC_REMOTES_STALE_MS = 60_000

/** The remote a plain "Sync" talks to: `origin` when configured (bd's
 *  default name), otherwise the first one. */
export function pickDefaultRemote(
  remotes: readonly SyncRemote[] | undefined
): SyncRemote | undefined {
  if (!remotes || remotes.length === 0) return undefined
  return remotes.find(r => r.name === 'origin') ?? remotes[0]
}

const HINT_PATTERNS: [SyncErrorHint, RegExp][] = [
  ['credentials', /Unauthenticated|Access denied|authentication fail/i],
  ['emptyGitRemote', /git remote has no branches/i],
  ['remoteDatabaseMissing', /database not found/i],
  [
    'divergentHistory',
    /no common ancestor|divergent histor|independently initiali[sz]e/i,
  ],
  ['doltCliMissing', /dolt CLI not found/i],
  [
    'unreachable',
    /connection refused|no such host|i\/o timeout|network is unreachable|could not resolve/i,
  ],
]

/**
 * Map bd's error text to a known cause (Collier-g3r). The raw text
 * stays visible; the hint says what to do about it.
 */
export function syncErrorHint(message: string): SyncErrorHint | undefined {
  return HINT_PATTERNS.find(([, pattern]) => pattern.test(message))?.[0]
}

export interface RunSyncOptions {
  /** Started by the auto-sync timer: no success toast, and a failure
   *  toasts only when the previous run did not fail the same way. */
  auto?: boolean
}

function openSyncView() {
  useWorkspaceStore.getState().setActiveView('sync')
}

function report(record: SyncRunRecord, previous: SyncRunRecord | undefined) {
  const t = i18n.t.bind(i18n)
  const auto = record.auto === true
  const repeated = auto && previous?.outcome === record.outcome
  switch (record.outcome) {
    case 'ok':
      if (!auto) toast.success(t(`beads.sync.done.${record.action}`))
      return
    case 'conflict':
      if (repeated) return
      toast.warning(t('beads.sync.conflictToast'), {
        description: record.message || undefined,
        action: { label: t('beads.sync.openView'), onClick: openSyncView },
      })
      return
    case 'busy':
      if (!auto) toast.info(t('beads.sync.busyToast'))
      return
    case 'stuck':
    case 'error':
      if (repeated) return
      toast.error(t(`beads.sync.${record.outcome}Toast`), {
        description: record.hint
          ? t(`beads.sync.hint.${record.hint}`)
          : record.message || undefined,
        action: { label: t('beads.sync.openView'), onClick: openSyncView },
      })
      return
  }
}

/**
 * Run `action` against `remote` for the workspace at `cwd`. Resolves
 * with the finished record, or `undefined` when a run was already in
 * flight. Never throws: failures end up in the record and a toast.
 */
export async function runSyncAction(
  cwd: string,
  action: SyncAction,
  remote: string,
  queryClient: QueryClient,
  options: RunSyncOptions = {}
): Promise<SyncRunRecord | undefined> {
  const store = useSyncStore.getState()
  if (store.running[cwd]) return undefined
  const previous = store.last[cwd]
  store.start(cwd, action)

  let record: SyncRunRecord
  try {
    const result = await commands.bdSyncRun(cwd, action, remote)
    record =
      result.status === 'ok'
        ? {
            action,
            remote,
            outcome: result.data.outcome,
            message: result.data.message,
            at: Date.now(),
            auto: options.auto,
          }
        : {
            action,
            remote,
            outcome: 'error',
            message: formatError(result.error),
            hint: syncErrorHint(formatError(result.error)),
            at: Date.now(),
            auto: options.auto,
          }
  } catch (err) {
    logger.error('bd sync run crashed', { err })
    record = {
      action,
      remote,
      outcome: 'error',
      message: formatError(err),
      at: Date.now(),
      auto: options.auto,
    }
  }

  useSyncStore.getState().finish(cwd, record)
  report(record, previous)
  if (record.outcome !== 'error') {
    // A pull may have changed anything; the watcher reports most of it,
    // but sync status, gates and comments are only re-read here.
    void queryClient.invalidateQueries({ queryKey: ['beads'] })
    // Ahead / behind from an earlier "Check remotes" is stale now.
    queryClient.removeQueries({ queryKey: ['sync-remote-check', cwd] })
  }
  return record
}
