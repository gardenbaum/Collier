/**
 * GateQueryNotice — loading and error state of the extra gate query
 * that the list and the board run while the Gate type filter is
 * active (`useFilteredIssues`). Without it a failed gate read would
 * look like "no gates" (Collier-5cn).
 */
import { useTranslation } from 'react-i18next'
import type { GateQueryState } from '@/hooks/useFilteredIssues'
import { formatBdError } from '@/lib/error-format'

export function GateQueryNotice({ gates }: { gates: GateQueryState | null }) {
  const { t } = useTranslation()
  if (gates === null) return null
  if (gates.isError) {
    return (
      <p
        role="alert"
        data-testid="gates-error"
        className="px-3 py-1 text-[12px] text-[color:var(--destructive)]"
      >
        {t('beads.issueList.gatesLoadFailed', {
          error: formatBdError(gates.error),
        })}
      </p>
    )
  }
  if (gates.isLoading) {
    return (
      <p
        role="status"
        data-testid="gates-loading"
        className="px-3 py-1 text-[12px] text-[color:var(--muted-foreground)]"
      >
        {t('beads.issueList.gatesLoading')}
      </p>
    )
  }
  return null
}
