/**
 * Server connections (wave 2027 A1): a workspace that `bd connect`
 * pointed at a `bd serve` (or hosted beads) URL keeps no database of
 * its own; every bd call goes over HTTP. The Sync view shows
 * `ServerConnectionPanel` for such a workspace (URL, protocol, project,
 * which credential bd sends, whether the server answers, Disconnect)
 * and `ConnectToServer` for a local one. Rust side:
 * `src-tauri/src/beads/connect.rs`.
 */
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Server, Unplug } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { commands } from '@/lib/tauri-bindings'
import { explainServerText, formatError } from '@/lib/error-format'
import { logger } from '@/lib/logger'
import { syncRemotesQueryKey } from '@/lib/remote-sync'

const connectionKey = (cwd: string) => ['beads', 'connection', cwd] as const

/** After bd switched the backend: start the watcher afresh (a live
 *  one for the same folder would otherwise be kept with its old
 *  poller and served reader) and read everything anew. */
async function reattach(
  cwd: string,
  queryClient: ReturnType<typeof useQueryClient>
) {
  await commands
    .restartWatchRepo(cwd)
    .catch(err => logger.warn('Failed to restart watcher', { err }))
  await queryClient.invalidateQueries({ queryKey: ['beads'] })
  await queryClient.invalidateQueries({ queryKey: syncRemotesQueryKey(cwd) })
}

function Fact({
  label,
  testId,
  children,
}: {
  label: string
  testId: string
  children: React.ReactNode
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-xs text-[color:var(--muted-foreground)]">{label}</dt>
      <dd data-testid={testId} className="min-w-0 text-sm break-words">
        {children}
      </dd>
    </div>
  )
}

export function ServerConnectionPanel({ cwd }: { cwd: string }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [busy, setBusy] = useState(false)
  const connection = useQuery({
    queryKey: connectionKey(cwd),
    queryFn: async () => {
      const result = await commands.bdConnection(cwd)
      if (result.status === 'ok') return result.data
      throw result.error
    },
  })

  const disconnect = async () => {
    setBusy(true)
    try {
      const result = await commands.bdDisconnect(cwd)
      if (result.status === 'error') {
        toast.error(formatError(result.error))
        return
      }
      toast.success(t('beads.connect.disconnected'))
      await reattach(cwd, queryClient)
    } finally {
      setBusy(false)
    }
  }

  const data = connection.data
  const auth = data?.authActive ?? 'none'
  return (
    <section
      data-testid="server-connection"
      aria-labelledby="server-connection-title"
      className="flex flex-col gap-3 border-b border-[color:var(--border)] p-4"
    >
      <div className="flex items-center gap-2">
        <Server aria-hidden="true" className="size-4 shrink-0" />
        <h3 id="server-connection-title" className="text-sm font-semibold">
          {t('beads.connect.title')}
        </h3>
        {data ? (
          <span
            data-testid="server-connection-state"
            data-reachable={data.reachable}
            className={
              data.reachable
                ? 'text-xs text-[color:var(--success)]'
                : 'text-xs text-[color:var(--danger)]'
            }
          >
            {data.reachable
              ? t('beads.connect.reachable')
              : t('beads.connect.unreachable')}
          </span>
        ) : null}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="ml-auto"
          data-testid="server-disconnect"
          disabled={busy}
          onClick={() => void disconnect()}
        >
          <Unplug aria-hidden="true" />
          {t('beads.connect.disconnect')}
        </Button>
      </div>
      {connection.error ? (
        <p role="alert" className="text-xs text-[color:var(--danger)]">
          {formatError(connection.error)}
        </p>
      ) : null}
      {data ? (
        <>
          <dl className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-4">
            <Fact label={t('beads.connect.url')} testId="server-url">
              <span className="font-mono">{data.url ?? '—'}</span>
            </Fact>
            <Fact label={t('beads.connect.protocol')} testId="server-protocol">
              {data.protocol ?? '—'}
            </Fact>
            <Fact label={t('beads.connect.project')} testId="server-project">
              <span className="font-mono" title={data.projectId ?? undefined}>
                {data.projectId?.slice(0, 8) ?? '—'}
              </span>
            </Fact>
            <Fact label={t('beads.connect.credential')} testId="server-auth">
              {t(`beads.connect.auth.${auth}`, {
                defaultValue: auth,
              })}
            </Fact>
          </dl>
          {data.error ? (
            <p
              data-testid="server-error"
              className="text-xs text-[color:var(--danger)]"
            >
              {explainServerText(data.error)}
            </p>
          ) : null}
          {data.reachable ? null : (
            <p
              data-testid="server-unreachable-hint"
              className="text-xs text-[color:var(--muted-foreground)]"
            >
              {t('beads.connect.unreachableHint')}
            </p>
          )}
          <p className="text-xs text-[color:var(--muted-foreground)]">
            {t('beads.connect.hint')}
          </p>
        </>
      ) : null}
    </section>
  )
}

export function ConnectToServer({ cwd }: { cwd: string }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const connect = async () => {
    setBusy(true)
    setError(null)
    try {
      const result = await commands.bdConnect(cwd, url)
      if (result.status === 'error') {
        setError(formatError(result.error))
        return
      }
      toast.success(t('beads.connect.connected', { url: result.data.url }))
      setOpen(false)
      await reattach(cwd, queryClient)
    } finally {
      setBusy(false)
    }
  }

  if (!open)
    return (
      <div className="flex items-center justify-between gap-2 border-b border-[color:var(--border)] px-4 py-2 text-xs text-[color:var(--muted-foreground)]">
        <span>{t('beads.connect.offer')}</span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid="server-connect-open"
          onClick={() => setOpen(true)}
        >
          <Server aria-hidden="true" />
          {t('beads.connect.open')}
        </Button>
      </div>
    )

  return (
    <form
      data-testid="server-connect-form"
      className="flex flex-col gap-2 border-b border-[color:var(--border)] p-4"
      onSubmit={event => {
        event.preventDefault()
        void connect()
      }}
    >
      <label htmlFor="server-connect-url" className="text-sm font-medium">
        {t('beads.connect.urlLabel')}
      </label>
      <div className="flex gap-2">
        <Input
          id="server-connect-url"
          data-testid="server-connect-url"
          value={url}
          placeholder="http://127.0.0.1:8080"
          autoComplete="off"
          spellCheck={false}
          onChange={event => setUrl(event.target.value)}
        />
        <Button
          type="submit"
          data-testid="server-connect-submit"
          disabled={busy || url.trim() === ''}
        >
          {t('beads.connect.submit')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            setOpen(false)
            setError(null)
          }}
        >
          {t('beads.common.cancel')}
        </Button>
      </div>
      <p className="text-xs text-[color:var(--muted-foreground)]">
        {t('beads.connect.formHint')}
      </p>
      {error ? (
        <p
          role="alert"
          data-testid="server-connect-error"
          className="font-mono text-xs text-[color:var(--danger)]"
        >
          {error}
        </p>
      ) : null}
    </form>
  )
}
