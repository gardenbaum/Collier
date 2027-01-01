/**
 * SyncStatusView — read-only Dolt sync status.
 *
 * On open it shows only local state from `commands.bdSyncStatus`
 * (branch, commit, uncommitted issue changes, configured remotes, last
 * auto-push); that query is cheap and refreshes with the other bd data.
 *
 * Commits ahead / behind, conflicts and reachability need a fetch from
 * every remote (`bd federation status`, which also holds the database
 * lock while it waits on the network). That runs only when the user
 * presses "Check remotes" — never on open, focus or data refresh.
 *
 * Each remote row offers "Sync" (`bd sync`: pull, conflict check,
 * push), "Pull" and "Push". The outcome of the last run (shared with
 * the header sync button and auto-sync) shows above the remotes; after
 * a conflict the user can settle it by keeping the local or taking the
 * remote version (`bd dolt pull --strategy` on embedded storage, the
 * Dolt CLI against the server otherwise; Collier-tqb). Known failure
 * causes come with a hint (`syncErrorHint`, Collier-g3r).
 *
 * The header line says where the issues live: embedded Dolt in this
 * clone, or a Dolt SQL server (whose changes show up live through the
 * watcher's poll, so there is nothing to pull).
 */
import type { ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Trans, useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  Cloud,
  RefreshCw,
  Satellite,
} from 'lucide-react'
import { commands } from '@/lib/tauri-bindings'
import type {
  RemoteCheck,
  StorageInfo,
  SyncAction,
  SyncRemote,
} from '@/lib/bindings'
import { formatError } from '@/lib/error-format'
import { runSyncAction, syncRemotesQueryKey } from '@/lib/remote-sync'
import { autoSyncIntervalMs } from '@/hooks/use-remote-sync'
import { usePreferences } from '@/services/preferences'
import { useSyncStore, type SyncRunRecord } from '@/store/sync-store'
import { useUIStore } from '@/store/ui-store'
import { EmptyState } from '@/components/atoms'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ConnectToServer, ServerConnectionPanel } from './ServerConnection'

export interface SyncStatusViewProps {
  /** Repository root passed to bd. */
  cwd: string
}

function RemoteRow({
  remote,
  check,
  running,
  onRun,
}: {
  remote: SyncRemote
  check: RemoteCheck | undefined
  running: SyncAction | undefined
  onRun: (action: SyncAction, remote: string) => void
}) {
  const { t } = useTranslation()
  const inSync = check?.ahead === 0 && check.behind === 0
  return (
    <li
      data-testid="sync-remote"
      data-remote-name={remote.name}
      data-checked={check ? 'true' : 'false'}
      className="flex flex-col gap-1 border-b border-[color:var(--border)] px-4 py-3"
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="text-sm font-medium text-[color:var(--foreground)]">
          {remote.name}
        </span>
        <Badge
          variant="outline"
          data-testid="sync-remote-kind"
          data-kind={remote.kind}
          title={t(`beads.sync.kindHint.${remote.kind}`)}
        >
          {t(`beads.sync.kind.${remote.kind}`)}
        </Badge>
        {check?.hasConflicts ? (
          <Badge variant="destructive" data-testid="sync-conflicts">
            {t('beads.views.sync.conflicts')}
          </Badge>
        ) : inSync ? (
          <Badge variant="secondary" data-testid="sync-in-sync">
            {t('beads.views.sync.inSync')}
          </Badge>
        ) : null}
        {check && !check.reachable ? (
          <Badge variant="outline" data-testid="sync-unreachable">
            {t('beads.views.sync.unreachable')}
          </Badge>
        ) : null}
      </div>
      <span
        title={remote.url}
        className="truncate font-mono text-xs text-[color:var(--muted-foreground)]"
      >
        {remote.url}
      </span>
      {check ? (
        <div className="flex gap-4 text-xs text-[color:var(--foreground)]">
          <span data-testid="sync-ahead">
            {check.ahead == null
              ? t('beads.views.sync.aheadUnknown')
              : t('beads.views.sync.ahead', { count: check.ahead })}
          </span>
          <span data-testid="sync-behind">
            {check.behind == null
              ? t('beads.views.sync.behindUnknown')
              : t('beads.views.sync.behind', { count: check.behind })}
          </span>
        </div>
      ) : (
        <span
          data-testid="sync-not-checked"
          className="text-xs text-[color:var(--muted-foreground)]"
        >
          {t('beads.views.sync.notChecked')}
        </span>
      )}
      {check?.reachError ? (
        <span className="font-mono text-xs text-[color:var(--danger)]">
          {check.reachError}
        </span>
      ) : null}
      <div className="flex flex-wrap gap-2 pt-1">
        <Button
          type="button"
          size="sm"
          variant="default"
          data-testid="sync-run-sync"
          disabled={running !== undefined}
          title={t('beads.sync.actionHint.sync')}
          onClick={() => onRun('sync', remote.name)}
        >
          <RefreshCw
            aria-hidden="true"
            className={running === 'sync' ? 'animate-spin' : undefined}
          />
          {t('beads.sync.action.sync')}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid="sync-run-pull"
          disabled={running !== undefined}
          title={t('beads.sync.actionHint.pull')}
          onClick={() => onRun('pull', remote.name)}
        >
          <ArrowDownToLine aria-hidden="true" />
          {t('beads.sync.action.pull')}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid="sync-run-push"
          disabled={running !== undefined}
          title={t('beads.sync.actionHint.push')}
          onClick={() => onRun('push', remote.name)}
        >
          <ArrowUpFromLine aria-hidden="true" />
          {t('beads.sync.action.push')}
        </Button>
      </div>
    </li>
  )
}

function Fact({
  label,
  testId,
  children,
}: {
  label: string
  testId: string
  children: ReactNode
}) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-[color:var(--muted-foreground)]">{label}</dt>
      <dd
        data-testid={testId}
        className="text-sm text-[color:var(--foreground)]"
      >
        {children}
      </dd>
    </div>
  )
}

function storageLabel(
  storage: StorageInfo,
  t: ReturnType<typeof useTranslation>['t']
): string {
  const host = storage.serverHost
    ? `${storage.serverHost}${storage.serverPort != null ? `:${storage.serverPort}` : ''}`
    : null
  const target = [host ?? storage.httpUrl, storage.database]
    .filter(Boolean)
    .join(' · ')
  return t(`beads.sync.storage.${storage.mode}`, { target })
}

/** Outcome of the last sync run, with conflict resolution. */
function LastRun({
  record,
  running,
  embedded,
  onRun,
}: {
  record: SyncRunRecord | undefined
  running: SyncAction | undefined
  embedded: boolean
  onRun: (action: SyncAction, remote: string) => void
}) {
  const { t, i18n } = useTranslation()
  if (running) {
    return (
      <div
        data-testid="sync-last-run"
        data-outcome="running"
        role="status"
        className="flex items-center gap-2 border-b border-[color:var(--border)] px-4 py-2 text-sm"
      >
        <RefreshCw aria-hidden="true" className="size-3.5 animate-spin" />
        {t(`beads.sync.runningAction.${running}`)}
      </div>
    )
  }
  if (!record) return null
  const time = new Date(record.at).toLocaleTimeString(i18n.language)
  const problem = record.outcome !== 'ok'
  return (
    <div
      data-testid="sync-last-run"
      data-outcome={record.outcome}
      role={problem ? 'alert' : 'status'}
      className="flex flex-col gap-1 border-b border-[color:var(--border)] px-4 py-2 text-sm"
    >
      <span
        className={
          problem
            ? 'font-medium text-[color:var(--danger)]'
            : 'text-[color:var(--foreground)]'
        }
      >
        {t(`beads.sync.lastRun.${record.outcome}`, { time })}
      </span>
      {record.hint ? (
        <span
          data-testid="sync-error-hint"
          className="text-xs text-[color:var(--foreground)]"
        >
          {t(`beads.sync.hint.${record.hint}`)}
        </span>
      ) : null}
      {record.message && problem ? (
        <span className="font-mono text-xs break-all text-[color:var(--muted-foreground)]">
          {record.message}
        </span>
      ) : null}
      {record.outcome === 'conflict' ? (
        <div className="flex flex-col gap-2 pt-1">
          <span className="text-xs text-[color:var(--muted-foreground)]">
            {embedded ? (
              t('beads.sync.conflictHelp')
            ) : (
              <Trans
                i18nKey="beads.sync.conflictServerHelp"
                components={{ code: <code className="font-mono" /> }}
              />
            )}
          </span>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="sync-keep-local"
              onClick={() => onRun('pull_keep_local', record.remote)}
            >
              {t('beads.sync.keepLocal')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="sync-take-remote"
              onClick={() => onRun('pull_take_remote', record.remote)}
            >
              {t('beads.sync.takeRemote')}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  )
}

export function SyncStatusView({ cwd }: SyncStatusViewProps) {
  const { t, i18n } = useTranslation()
  // Local and cheap: under the `beads` prefix so it refreshes with the
  // other bd data (window focus, watcher, data reset).
  const queryClient = useQueryClient()
  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ['beads', 'sync-status', cwd],
    queryFn: async () => {
      const result = await commands.bdSyncStatus(cwd)
      if (result.status === 'ok') {
        // Keep the header button and auto-sync in step with a remote
        // added or removed since they last looked.
        queryClient.setQueryData(syncRemotesQueryKey(cwd), result.data.remotes)
        return result.data
      }
      throw result.error
    },
  })
  // Network-bound: outside the `beads` prefix and disabled, so only the
  // "Check remotes" button runs it (no automatic refetch, no retry).
  const remoteCheck = useQuery({
    queryKey: ['sync-remote-check', cwd],
    queryFn: async () => {
      const result = await commands.bdSyncCheckRemotes(cwd)
      if (result.status === 'ok') return result.data
      throw result.error
    },
    enabled: false,
    retry: false,
  })

  const running = useSyncStore(state => state.running[cwd])
  const lastRun = useSyncStore(state => state.last[cwd])
  const { data: preferences } = usePreferences()
  const autoSyncMs = autoSyncIntervalMs(preferences?.auto_sync_minutes)

  const handleRun = (action: SyncAction, remote: string) => {
    void (async () => {
      const record = await runSyncAction(cwd, action, remote, queryClient)
      // A conflict settled by a strategy pull still has to be
      // published: follow up with a full sync.
      if (
        record?.outcome === 'ok' &&
        (action === 'pull_keep_local' || action === 'pull_take_remote')
      ) {
        await runSyncAction(cwd, 'sync', remote, queryClient)
      }
    })()
  }

  const checks = remoteCheck.data ?? []
  const lastPush = data?.lastPush ? new Date(data.lastPush) : null
  const checkedAt = remoteCheck.dataUpdatedAt
    ? new Date(remoteCheck.dataUpdatedAt)
    : null

  return (
    <section
      data-testid="sync-view"
      aria-label={t('beads.views.sync.title')}
      aria-busy={isLoading ? 'true' : undefined}
      className="flex h-full min-h-0 flex-col bg-[color:var(--background)] text-[color:var(--foreground)]"
    >
      <div className="flex items-center justify-between border-b border-[color:var(--border)] px-4 py-2 text-xs text-[color:var(--muted-foreground)]">
        <span data-testid="sync-storage" data-mode={data?.storage.mode}>
          {data ? storageLabel(data.storage, t) : null}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid="sync-refresh"
          disabled={isFetching}
          onClick={() => void refetch()}
        >
          <RefreshCw aria-hidden="true" />
          {t('beads.views.sync.refresh')}
        </Button>
      </div>
      {isLoading ? (
        <div
          data-testid="sync-loading"
          className="flex min-h-0 flex-1 flex-col"
        >
          {[0, 1, 2].map(i => (
            <div
              key={i}
              data-testid="sync-skeleton"
              className="m-2 h-9 rounded-[var(--radius)] bg-[color:var(--surface-high)]"
            />
          ))}
        </div>
      ) : error || !data ? (
        <div
          data-testid="sync-error"
          role="alert"
          className="flex flex-col gap-1 p-4 text-sm"
        >
          <span className="font-medium text-[color:var(--danger)]">
            {t('beads.views.sync.error')}
          </span>
          <span className="font-mono text-xs text-[color:var(--muted-foreground)]">
            {formatError(error)}
          </span>
        </div>
      ) : data.storage.mode === 'http' ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <ServerConnectionPanel cwd={cwd} />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <ConnectToServer cwd={cwd} />
          <dl
            data-testid="sync-summary"
            className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-4 border-b border-[color:var(--border)] p-4"
          >
            <Fact label={t('beads.views.sync.branch')} testId="sync-branch">
              <span className="font-mono">{data.branch}</span>
            </Fact>
            <Fact label={t('beads.views.sync.commit')} testId="sync-commit">
              <span title={data.commit} className="font-mono">
                {data.commit.slice(0, 8)}
              </span>
            </Fact>
            <Fact
              label={t('beads.views.sync.pendingLabel')}
              testId="sync-pending"
            >
              {data.uncommittedIssues > 0 ? (
                <span className="inline-flex items-center gap-1">
                  <AlertTriangle
                    aria-hidden="true"
                    className="size-3.5 text-[color:var(--danger)]"
                  />
                  {t('beads.views.sync.pending', {
                    count: data.uncommittedIssues,
                  })}
                </span>
              ) : (
                t('beads.views.sync.noPending')
              )}
            </Fact>
            <Fact
              label={t('beads.views.sync.lastPush')}
              testId="sync-last-push"
            >
              {lastPush && !Number.isNaN(lastPush.getTime()) ? (
                <time dateTime={data.lastPush ?? undefined}>
                  {lastPush.toLocaleString(i18n.language)}
                </time>
              ) : (
                t('beads.views.sync.neverPushed')
              )}
            </Fact>
          </dl>
          {data.storage.mode !== 'embedded' ? (
            <p
              data-testid="sync-live-hint"
              className="border-b border-[color:var(--border)] px-4 py-2 text-xs text-[color:var(--muted-foreground)]"
            >
              {t('beads.sync.liveHint')}
            </p>
          ) : null}
          <LastRun
            record={lastRun}
            running={running}
            embedded={data.storage.mode === 'embedded'}
            onRun={handleRun}
          />
          {data.remotes.length === 0 ? (
            <div
              data-testid="sync-no-remote"
              className="flex flex-1 items-center justify-center"
            >
              <EmptyState
                icon={Cloud}
                title={t('beads.views.sync.empty.title')}
                body={
                  <Trans
                    i18nKey="beads.views.sync.empty.body"
                    components={{
                      code: <code className="font-mono" />,
                    }}
                  />
                }
              />
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[color:var(--border)] px-4 py-2 text-xs text-[color:var(--muted-foreground)]">
                <span
                  data-testid="sync-auto"
                  className="flex items-center gap-2"
                >
                  {autoSyncMs === null
                    ? t('beads.sync.autoOff')
                    : t('beads.sync.autoEvery', {
                        count: autoSyncMs / 60_000,
                      })}
                  <button
                    type="button"
                    data-testid="sync-auto-settings"
                    className="underline underline-offset-2 hover:text-[color:var(--foreground)]"
                    onClick={() =>
                      useUIStore.getState().setPreferencesOpen(true)
                    }
                  >
                    {t('beads.sync.autoChange')}
                  </button>
                </span>
                <span data-testid="sync-check-hint">
                  {remoteCheck.isFetching
                    ? t('beads.views.sync.checking')
                    : checkedAt
                      ? t('beads.views.sync.checkedAt', {
                          time: checkedAt.toLocaleTimeString(i18n.language),
                        })
                      : t('beads.views.sync.checkHint')}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="sync-check-remotes"
                  disabled={remoteCheck.isFetching}
                  onClick={() => void remoteCheck.refetch()}
                >
                  <Satellite aria-hidden="true" />
                  {t('beads.views.sync.checkRemotes')}
                </Button>
              </div>
              {remoteCheck.error ? (
                <div
                  data-testid="sync-check-error"
                  role="alert"
                  className="flex flex-col gap-1 border-b border-[color:var(--border)] px-4 py-2 text-sm"
                >
                  <span className="font-medium text-[color:var(--danger)]">
                    {t('beads.views.sync.checkError')}
                  </span>
                  <span className="font-mono text-xs text-[color:var(--muted-foreground)]">
                    {formatError(remoteCheck.error)}
                  </span>
                </div>
              ) : null}
              <ul data-testid="sync-remotes" className="flex flex-col">
                {data.remotes.map(remote => (
                  <RemoteRow
                    key={remote.name}
                    remote={remote}
                    check={checks.find(c => c.name === remote.name)}
                    running={running}
                    onRun={handleRun}
                  />
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </section>
  )
}
