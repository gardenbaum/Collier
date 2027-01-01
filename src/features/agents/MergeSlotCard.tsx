/**
 * MergeSlotCard — the workspace's merge slot (`bd merge-slot`, Wave C
 * package 1): who may resolve merge conflicts right now, who waits,
 * and the actions a person needs around it: create the slot, take it,
 * queue for it, or free it after an agent crashed while holding it.
 * Freeing someone else's slot asks for a second click.
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { GitMerge } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import type { MergeSlotAction } from '@/lib/bindings'
import { commands } from '@/lib/tauri-bindings'
import { formatBdError } from '@/lib/error-format'

const mergeSlotQueryKey = (cwd: string) => ['beads', 'merge-slot', cwd] as const

export function MergeSlotCard({ cwd }: { cwd: string }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  // The slot a first click on Free armed: a second click frees only
  // that slot (same workspace, same holder), never another one.
  const [armed, setArmed] = useState<{ cwd: string; holder: string } | null>(
    null
  )
  const slot = useQuery({
    queryKey: mergeSlotQueryKey(cwd),
    queryFn: async () => {
      const result = await commands.bdMergeSlot(cwd)
      if (result.status === 'ok') return result.data
      throw result.error
    },
  })
  const act = useMutation({
    mutationFn: async (action: MergeSlotAction) => {
      const result = await commands.bdMergeSlotAct(cwd, action)
      if (result.status === 'ok') return result.data
      throw result.error
    },
    onSuccess: data => {
      setArmed(null)
      queryClient.setQueryData(mergeSlotQueryKey(cwd), data)
      void queryClient.invalidateQueries({ queryKey: ['beads'] })
    },
    onError: error => {
      setArmed(null)
      toast.error(formatBdError(error))
    },
  })

  if (slot.error) {
    return (
      <p
        role="alert"
        data-testid="merge-slot-error"
        className="text-xs text-[color:var(--danger)]"
      >
        {t('beads.views.agents.mergeSlot.failed', {
          error: formatBdError(slot.error),
        })}
      </p>
    )
  }
  const data = slot.data
  if (!data) return null
  const busy = act.isPending

  const confirmRelease =
    armed !== null && armed.cwd === cwd && armed.holder === (data.holder ?? '')
  let status: string
  if (!data.exists) status = t('beads.views.agents.mergeSlot.none')
  else if (data.holder === null) status = t('beads.views.agents.mergeSlot.free')
  else status = t('beads.views.agents.mergeSlot.held', { holder: data.holder })

  return (
    <section
      data-testid="merge-slot"
      data-state={!data.exists ? 'none' : data.holder ? 'held' : 'free'}
      aria-labelledby="merge-slot-title"
      className="flex flex-col gap-2 rounded-[var(--radius)] border border-[color:var(--border)] p-3"
    >
      <div className="flex items-start gap-2">
        <GitMerge className="mt-0.5 size-4 shrink-0" aria-hidden />
        <div className="min-w-0 flex-1">
          <h3 id="merge-slot-title" className="text-ui font-semibold">
            {t('beads.views.agents.mergeSlot.title')}
          </h3>
          <p
            data-testid="merge-slot-status"
            className="text-xs text-[color:var(--muted-foreground)]"
          >
            {status}
          </p>
          {data.waiters.length > 0 ? (
            <p
              data-testid="merge-slot-waiters"
              className="text-xs text-[color:var(--muted-foreground)]"
            >
              {t('beads.views.agents.mergeSlot.waiters', {
                names: data.waiters.join(', '),
                count: data.waiters.length,
              })}
            </p>
          ) : null}
        </div>
        <div className="flex shrink-0 flex-wrap justify-end gap-1.5">
          {!data.exists ? (
            <Button
              size="sm"
              variant="outline"
              data-testid="merge-slot-create"
              disabled={busy}
              onClick={() => act.mutate('create')}
            >
              {t('beads.views.agents.mergeSlot.create')}
            </Button>
          ) : data.holder === null ? (
            <Button
              size="sm"
              variant="outline"
              data-testid="merge-slot-acquire"
              disabled={busy}
              onClick={() => act.mutate('acquire')}
            >
              {t('beads.views.agents.mergeSlot.acquire')}
            </Button>
          ) : (
            <>
              <Button
                size="sm"
                variant="outline"
                data-testid="merge-slot-wait"
                disabled={busy}
                onClick={() => act.mutate('wait')}
              >
                {t('beads.views.agents.mergeSlot.wait')}
              </Button>
              <Button
                size="sm"
                variant={confirmRelease ? 'destructive' : 'outline'}
                data-testid="merge-slot-release"
                disabled={busy}
                title={t('beads.views.agents.mergeSlot.releaseHint')}
                onClick={() =>
                  confirmRelease
                    ? act.mutate('release')
                    : setArmed({ cwd, holder: data.holder ?? '' })
                }
              >
                {confirmRelease
                  ? t('beads.views.agents.mergeSlot.releaseConfirm')
                  : t('beads.views.agents.mergeSlot.release')}
              </Button>
            </>
          )}
        </div>
      </div>
      {!data.exists ? (
        <p className="text-2xs text-[color:var(--muted-foreground)]">
          {t('beads.views.agents.mergeSlot.explain')}
        </p>
      ) : null}
    </section>
  )
}
