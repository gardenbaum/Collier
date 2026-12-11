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
 * Strictly read-only: there is deliberately no sync, push or pull
 * action; `bd sync` stays in the CLI.
 */
import type { ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Trans, useTranslation } from 'react-i18next'
import { AlertTriangle, Cloud, RefreshCw, Satellite } from 'lucide-react'
import { commands } from '@/lib/tauri-bindings'
import type { RemoteCheck, SyncRemote } from '@/lib/bindings'
import { formatError } from '@/lib/error-format'
import { EmptyState } from '@/components/atoms'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'

export interface SyncStatusViewProps {
  /** Repository root passed to bd. */
  cwd: string
}

function RemoteRow({
  remote,
  check,
}: {
  remote: SyncRemote
  check: RemoteCheck | undefined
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
          <bdi>{remote.name}</bdi>
        </span>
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
        dir="ltr"
        title={remote.url}
        className="truncate font-mono text-xs [text-align:match-parent] text-[color:var(--muted-foreground)]"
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
          <bdi>{check.reachError}</bdi>
        </span>
      ) : null}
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

export function SyncStatusView({ cwd }: SyncStatusViewProps) {
  const { t, i18n } = useTranslation()
  // Local and cheap: under the `beads` prefix so it refreshes with the
  // other bd data (window focus, watcher, data reset).
  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ['beads', 'sync-status', cwd],
    queryFn: async () => {
      const result = await commands.bdSyncStatus(cwd)
      if (result.status === 'ok') return result.data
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
        <span>
          <Trans
            i18nKey="beads.views.sync.readOnly"
            components={{ code: <code dir="ltr" className="font-mono" /> }}
          />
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
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <dl
            data-testid="sync-summary"
            className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-4 border-b border-[color:var(--border)] p-4"
          >
            <Fact label={t('beads.views.sync.branch')} testId="sync-branch">
              <span dir="ltr" className="font-mono">
                {data.branch}
              </span>
            </Fact>
            <Fact label={t('beads.views.sync.commit')} testId="sync-commit">
              <span dir="ltr" title={data.commit} className="font-mono">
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
                      code: <code dir="ltr" className="font-mono" />,
                    }}
                  />
                }
              />
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[color:var(--border)] px-4 py-2 text-xs text-[color:var(--muted-foreground)]">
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
