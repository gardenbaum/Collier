/**
 * «Zurückholen» / «Freigeben» for an orphaned claim in the Agents
 * view (wave «Zeit und Aufräumen», package 2).
 *
 *   - expired bd 1.4 lease → `bd reclaim --id` (bd reopens the issue
 *     and records the stale lease as a recovery event);
 *   - no lease (claim from another machine or a plain update) →
 *     `bd unclaim --force --if-assignee`, a compare-and-swap that
 *     leaves a claim someone took over in the meantime alone.
 *
 * Both take the work away from its holder, so the first click asks
 * for a second one.
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import type { LeaseState } from '@/lib/bindings'
import { commands } from '@/lib/tauri-bindings'
import { formatBdError } from '@/lib/error-format'

export interface ReleaseClaimProps {
  cwd: string
  id: string
  /** The holder; '' for work in progress nobody holds. */
  assignee: string
  lease: LeaseState
}

export function ReleaseClaim({ cwd, id, assignee, lease }: ReleaseClaimProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [confirming, setConfirming] = useState(false)
  const reclaim = lease === 'expired'
  const mutation = useMutation({
    mutationFn: async () => {
      if (reclaim) {
        const result = await commands.bdReclaim(cwd, id)
        if (result.status !== 'ok') throw result.error
        return result.data > 0
      }
      const result = await commands.bdUnclaim(cwd, id, assignee || null)
      if (result.status !== 'ok') throw result.error
      return true
    },
    onSuccess: done => {
      setConfirming(false)
      void queryClient.invalidateQueries({ queryKey: ['beads'] })
      if (done) toast.success(t('beads.views.agents.release.done', { id }))
      else toast.info(t('beads.views.agents.release.nothing', { id }))
    },
    onError: error => {
      setConfirming(false)
      toast.error(formatBdError(error))
    },
  })
  const label = reclaim
    ? t('beads.views.agents.release.reclaim')
    : t('beads.views.agents.release.release')
  const button =
    'shrink-0 rounded-[var(--radius)] border border-[color:var(--border)] px-2 py-0.5 text-[11px] hover:bg-[color:var(--sidebar-accent)] disabled:opacity-50'

  if (!confirming) {
    return (
      <button
        type="button"
        data-testid={`agent-release-${id}`}
        data-action={reclaim ? 'reclaim' : 'release'}
        title={
          reclaim
            ? t('beads.views.agents.release.reclaimHint')
            : t('beads.views.agents.release.releaseHint')
        }
        onClick={() => setConfirming(true)}
        className={button}
      >
        {label}
      </button>
    )
  }
  return (
    <span className="flex shrink-0 items-center gap-1">
      <button
        type="button"
        data-testid={`agent-release-confirm-${id}`}
        disabled={mutation.isPending}
        onClick={() => mutation.mutate()}
        className={`${button} text-[color:var(--danger)]`}
      >
        {t('beads.views.agents.release.confirm', { action: label })}
      </button>
      <button
        type="button"
        data-testid={`agent-release-cancel-${id}`}
        disabled={mutation.isPending}
        onClick={() => setConfirming(false)}
        className={button}
      >
        {t('beads.common.cancel')}
      </button>
    </span>
  )
}
