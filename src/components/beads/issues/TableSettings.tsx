/**
 * TableSettings — the issue list's column, density and grouping
 * controls (Collier wave «Mensch und Agenten im Blick», package 4).
 * Columns can be shown or hidden (id and title always show) and
 * moved left or right; widths are set by dragging the header edges.
 * Everything is stored in `useIssueTableStore` and saved views carry
 * a copy.
 */
import { useTranslation } from 'react-i18next'
import { ArrowLeft, ArrowRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  FIXED_COLUMNS,
  isDefaultTable,
  TABLE_GROUPS,
  type RowDensity,
  type TableGroup,
} from '@/lib/table-columns'
import { useIssueTableStore } from '@/store/issue-table-store'

export function TableSettings() {
  const { t } = useTranslation()
  const table = useIssueTableStore(s => s.table)
  const store = () => useIssueTableStore.getState()

  return (
    <div
      data-testid="table-settings"
      className="flex flex-wrap items-start gap-4 border-b border-[color:var(--border)] px-3 py-2 text-[12px]"
    >
      <fieldset className="flex flex-col gap-1">
        <legend className="mb-1 font-medium">{t('beads.table.columns')}</legend>
        <ul role="list" className="flex flex-col gap-0.5">
          {table.order.map((id, index) => {
            const label = t(`beads.issueList.columns.${id}`)
            const fixed = FIXED_COLUMNS.includes(id)
            return (
              <li key={id} className="flex items-center gap-1">
                <label className="flex w-36 items-center gap-1.5">
                  <input
                    type="checkbox"
                    data-testid={`table-column-${id}`}
                    checked={!table.hidden.includes(id)}
                    disabled={fixed}
                    onChange={() => store().toggleColumn(id)}
                  />
                  {label}
                </label>
                <button
                  type="button"
                  data-testid={`table-column-${id}-left`}
                  aria-label={t('beads.table.moveLeft', { column: label })}
                  disabled={index === 0}
                  onClick={() => store().moveColumn(id, -1)}
                  className="rounded-[var(--radius)] p-0.5 hover:bg-[color:var(--sidebar-accent)] disabled:opacity-30"
                >
                  <ArrowLeft className="size-3" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  data-testid={`table-column-${id}-right`}
                  aria-label={t('beads.table.moveRight', { column: label })}
                  disabled={index === table.order.length - 1}
                  onClick={() => store().moveColumn(id, 1)}
                  className="rounded-[var(--radius)] p-0.5 hover:bg-[color:var(--sidebar-accent)] disabled:opacity-30"
                >
                  <ArrowRight className="size-3" aria-hidden="true" />
                </button>
              </li>
            )
          })}
        </ul>
      </fieldset>

      <div className="flex flex-col gap-2">
        <label className="flex flex-col gap-1">
          <span className="font-medium">{t('beads.table.density')}</span>
          <select
            data-testid="table-density"
            value={table.density}
            onChange={e => store().setDensity(e.target.value as RowDensity)}
            className="rounded-[var(--radius)] border border-[color:var(--border)] bg-transparent px-1 py-0.5"
          >
            <option value="comfortable">
              {t('beads.table.densityComfortable')}
            </option>
            <option value="compact">{t('beads.table.densityCompact')}</option>
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-medium">{t('beads.table.groupBy')}</span>
          <select
            data-testid="table-group"
            value={table.groupBy}
            onChange={e => store().setGroupBy(e.target.value as TableGroup)}
            className="rounded-[var(--radius)] border border-[color:var(--border)] bg-transparent px-1 py-0.5"
          >
            {TABLE_GROUPS.map(group => (
              <option key={group} value={group}>
                {t(`beads.table.group.${group}`)}
              </option>
            ))}
          </select>
        </label>
        <Button
          size="sm"
          variant="ghost"
          data-testid="table-reset"
          disabled={isDefaultTable(table)}
          onClick={() => store().reset()}
        >
          {t('beads.table.reset')}
        </Button>
        <p className="max-w-56 text-[11px] text-[color:var(--muted-foreground)]">
          {t('beads.table.hint')}
        </p>
      </div>
    </div>
  )
}
