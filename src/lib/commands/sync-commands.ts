import { ArrowDownToLine, ArrowUpFromLine, RefreshCw } from 'lucide-react'
import i18n from '@/i18n/config'
import { queryClient } from '@/lib/query-client'
import {
  fetchSyncRemotes,
  pickDefaultRemote,
  runSyncAction,
} from '@/lib/remote-sync'
import type { SyncAction } from '@/lib/bindings'
import { useWorkspaceStore } from '@/store/workspace-store'
import type { AppCommand, CommandContext } from './types'

/**
 * Sync commands: exchange data with the workspace's default Dolt remote
 * (`origin`, else the first). They back the page-header Sync button and
 * the command palette; the sync view's per-remote buttons use the same
 * runner (`runSyncAction`) with an explicit remote.
 */
async function runOnDefaultRemote(
  action: SyncAction,
  context: CommandContext
): Promise<void> {
  const cwd = useWorkspaceStore.getState().repoPath
  if (cwd === null) return
  const remote = pickDefaultRemote(await fetchSyncRemotes(queryClient, cwd))
  if (remote === undefined) {
    context.showToast(i18n.t('beads.sync.noRemote'), 'info')
    return
  }
  await runSyncAction(cwd, action, remote.name, queryClient)
}

const hasWorkspace = () => useWorkspaceStore.getState().repoPath !== null

export const syncCommands: AppCommand[] = [
  {
    id: 'sync-now',
    labelKey: 'commands.syncNow.label',
    descriptionKey: 'commands.syncNow.description',
    icon: RefreshCw,
    group: 'sync',
    keywords: ['sync', 'dolt', 'remote', 'pull', 'push', 'refresh'],
    execute: context => runOnDefaultRemote('sync', context),
    isAvailable: hasWorkspace,
  },
  {
    id: 'sync-pull',
    labelKey: 'commands.syncPull.label',
    descriptionKey: 'commands.syncPull.description',
    icon: ArrowDownToLine,
    group: 'sync',
    keywords: ['pull', 'fetch', 'dolt', 'remote', 'update'],
    execute: context => runOnDefaultRemote('pull', context),
    isAvailable: hasWorkspace,
  },
  {
    id: 'sync-push',
    labelKey: 'commands.syncPush.label',
    descriptionKey: 'commands.syncPush.description',
    icon: ArrowUpFromLine,
    group: 'sync',
    keywords: ['push', 'publish', 'dolt', 'remote'],
    execute: context => runOnDefaultRemote('push', context),
    isAvailable: hasWorkspace,
  },
]
