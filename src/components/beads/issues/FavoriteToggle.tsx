/**
 * Star button in the issue header (Work-01 D, Collier-3jg.12): marks
 * the issue as a favourite of the workspace. `s` on the cursor row
 * does the same from the table. A local setting, never bd state.
 */
import { Star } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useFavoritesStore, useIsFavorite } from '@/store/favorites-store'

export function FavoriteToggle({
  cwd,
  issueId,
}: {
  cwd: string
  issueId: string
}) {
  const { t } = useTranslation()
  const starred = useIsFavorite(cwd, issueId)
  const label = starred
    ? t('beads.issueDetail.favorite.remove')
    : t('beads.issueDetail.favorite.add')
  return (
    <button
      type="button"
      data-testid="issue-detail-favorite"
      aria-pressed={starred}
      aria-label={label}
      aria-keyshortcuts="S"
      title={`${label} (S)`}
      onClick={() => useFavoritesStore.getState().toggle(cwd, issueId)}
      className="inline-flex size-6 items-center justify-center rounded-[var(--radius)] text-[color:var(--muted-foreground)] hover:text-[color:var(--foreground)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[color:var(--ring)]"
    >
      <Star
        size={13}
        aria-hidden="true"
        className={starred ? 'fill-current text-amber-500' : undefined}
      />
    </button>
  )
}
