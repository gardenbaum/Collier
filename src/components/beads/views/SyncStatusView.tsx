/**
 * SyncStatusView — read-only sync status (Dolt vs version control).
 *
 * v1 ships as an empty state. v2 will issue both `bd vc status` and
 * `bd dolt status` in parallel and render each as a JSON card.
 */
import { Cloud } from 'lucide-react'
import { Trans, useTranslation } from 'react-i18next'
import { EmptyState } from '@/components/atoms'

export interface SyncStatusViewProps {
  /** Repository root (unused for v1). */
  cwd: string
}

export function SyncStatusView({ cwd: _cwd }: SyncStatusViewProps) {
  const { t } = useTranslation()
  return (
    <section
      data-testid="sync-view"
      aria-label={t('beads.views.sync.title')}
      className="flex h-full flex-col"
    >
      <div
        data-testid="sync-empty"
        className="flex flex-1 items-center justify-center"
      >
        <EmptyState
          icon={Cloud}
          title={t('beads.views.sync.empty.title')}
          body={
            <Trans
              i18nKey="beads.views.sync.empty.body"
              components={{ code: <code className="font-mono" /> }}
            />
          }
        />
      </div>
    </section>
  )
}
