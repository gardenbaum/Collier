/**
 * WispList — ephemeral issues (wisps) at the end of «Templates» (wave
 * «Collier verbindet», package 6). Agents and `bd create --ephemeral`
 * write them to a table Dolt does not version; bd hides them from the
 * issue list and drops them after their TTL. «Keep» promotes one to a
 * permanent issue under the same id (`bd promote`).
 */
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { formatBdError } from '@/lib/error-format'
import { usePromote, useWisps } from '@/hooks/useStates'

export function WispList({
  cwd,
  onOpenIssue,
}: {
  cwd: string
  onOpenIssue: (id: string) => void
}) {
  const { t } = useTranslation()
  const wisps = useWisps(cwd)
  const promote = usePromote(cwd)
  const rows = wisps.data ?? []

  return (
    <section
      data-testid="wisps"
      className="flex flex-col gap-2 rounded-[var(--radius)] border border-[color:var(--border)] p-3"
    >
      <h2 className="text-[13px] font-semibold">{t('beads.wisps.title')}</h2>
      <p className="text-[12px] text-[color:var(--muted-foreground)]">
        {t('beads.wisps.hint')}
      </p>
      {wisps.isError ? (
        <p role="alert" data-testid="wisps-error" className="text-[12px]">
          {formatBdError(wisps.error)}
        </p>
      ) : null}
      {wisps.isSuccess && rows.length === 0 ? (
        <p data-testid="wisps-empty" className="text-[12px]">
          {t('beads.wisps.empty')}
        </p>
      ) : null}
      {rows.length > 0 ? (
        <ul data-testid="wisps-list" className="flex flex-col gap-1">
          {rows.map(w => (
            <li
              key={w.id}
              data-testid="wisp-row"
              className="flex flex-wrap items-center gap-2 text-[12px]"
            >
              <span className="font-mono text-[11px] text-[color:var(--muted-foreground)]">
                {w.id}
              </span>
              <span className="min-w-0 flex-1 truncate">{w.title}</span>
              {w.wispType ? (
                <span className="text-[color:var(--muted-foreground)]">
                  {w.wispType}
                </span>
              ) : null}
              <Button
                size="sm"
                variant="outline"
                data-testid="wisp-promote"
                disabled={promote.isPending}
                onClick={() =>
                  promote.mutate(w.id, {
                    onSuccess: id => {
                      toast.success(t('beads.wisps.promoted', { id }))
                      onOpenIssue(id)
                    },
                    onError: error => toast.error(formatBdError(error)),
                  })
                }
              >
                {t('beads.wisps.promote')}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  )
}
