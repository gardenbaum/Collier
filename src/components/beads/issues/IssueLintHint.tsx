/**
 * Hint in the issue detail when `bd lint` misses recommended sections
 * for the issue's type (wave «Sicherheitsnetz und Vorlagen», package
 * 4), e.g. Acceptance Criteria for a task. Open issues only; nothing
 * shows when bd finds nothing or the check fails.
 */
import { useTranslation } from 'react-i18next'
import type { Issue } from '@/lib/bindings'
import { useIssueLint } from '@/hooks/useIssueHygiene'

export function IssueLintHint({ cwd, issue }: { cwd: string; issue: Issue }) {
  const { t } = useTranslation()
  const lint = useIssueLint(
    cwd,
    issue.id,
    issue.updated_at,
    issue.status !== 'closed'
  )
  const missing = lint.data ?? []
  if (missing.length === 0) return null
  return (
    <p
      data-testid="issue-lint-hint"
      className="rounded-[var(--radius)] border border-[color:var(--border)] px-3 py-2 text-[12px] text-[color:var(--muted-foreground)]"
    >
      {t('beads.lint.missing', { sections: missing.join(', ') })}
    </p>
  )
}
