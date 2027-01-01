/**
 * ServerStateNotice — a `bd connect` workspace whose server stopped
 * answering (wave 2027 A5). The Rust poll sends `beads-server-state`
 * after two failed probes in a row and again once the server answers;
 * meanwhile the views keep what Collier read last and changes fail, so
 * the notice says why and what to do.
 */
import { useEffect, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { CloudOff } from 'lucide-react'
import { explainServerText } from '@/lib/error-format'
import { logger } from '@/lib/logger'

/** The event the Rust http poll sends (`SERVER_STATE_EVENT`). */
export const SERVER_STATE_EVENT = 'beads-server-state'

interface ServerState {
  repoPath: string
  reachable: boolean
  error: string | null
}

export function ServerStateNotice({ cwd }: { cwd: string }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [down, setDown] = useState<{ cwd: string; error: string } | null>(null)
  // A switch starts a new watcher, whose poll only reports a server
  // that is (still) down. A notice kept from before could outlive the
  // outage, so a switch forgets it.
  const [shownCwd, setShownCwd] = useState(cwd)
  if (shownCwd !== cwd) {
    setShownCwd(cwd)
    setDown(null)
  }

  useEffect(() => {
    let active = true
    const unlisten = listen<ServerState>(SERVER_STATE_EVENT, event => {
      const state = event.payload
      if (!active || state.repoPath !== cwd) return
      setDown(state.reachable ? null : { cwd, error: state.error ?? '' })
      void queryClient.invalidateQueries({
        queryKey: ['beads', 'connection', cwd],
      })
    }).catch((err: unknown) => {
      logger.error(`Failed to set up ${SERVER_STATE_EVENT} listener`, { err })
      return undefined
    })
    return () => {
      active = false
      void unlisten.then(stop => stop?.())
    }
  }, [cwd, queryClient])

  if (!down || down.cwd !== cwd) return null
  return (
    <div
      role="alert"
      data-testid="server-state-notice"
      className="flex shrink-0 items-start gap-2 border-b border-[color:var(--border)] bg-[color:var(--secondary)] px-6 py-1.5 text-xs"
    >
      <CloudOff
        className="mt-0.5 size-3.5 shrink-0 text-[color:var(--danger)]"
        aria-hidden
      />
      <div className="flex flex-col gap-0.5">
        <p>
          {down.error
            ? explainServerText(down.error)
            : t('beads.connect.unreachable')}
        </p>
        <p className="text-[color:var(--muted-foreground)]">
          {t('beads.connect.staleNotice')}
        </p>
      </div>
    </div>
  )
}
