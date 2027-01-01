/**
 * ReportsView — «Reports» (wave «Collier verbindet», package 4).
 *
 * Numbers for a weekly look back, computed in Rust from the workspace
 * snapshot (`bd_report`): issues done per week, lead time from
 * creation to closing, open work by priority and age, and the
 * progress of open epics. «Export CSV» writes the same numbers to a
 * file (`bd_report_csv`).
 *
 * The throughput chart is one series in the app's accent colour, so it
 * needs no legend; every bar has a hover title and the table under it
 * carries the same numbers for screen readers and colour-blind readers.
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery } from '@tanstack/react-query'
import { save as saveDialog } from '@tauri-apps/plugin-dialog'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { commands } from '@/lib/tauri-bindings'
import type { Report, ReportRequest } from '@/lib/bindings'
import { formatBdError } from '@/lib/error-format'
import { useMinuteClock } from '@/hooks/useClock'
import { ErrorNotice } from '@/components/atoms/ErrorNotice'

const RANGES = [4, 12, 26] as const
const AGE_KEYS = ['week', 'month', 'quarter', 'older'] as const
const CSV_FILTER = [{ name: 'CSV', extensions: ['csv'] }]

const sectionClass = 'flex flex-col gap-2'
const headingClass = 'text-ui font-semibold'
const cellClass = 'px-2 py-1 text-end tabular-nums'

export function ReportsView({
  cwd,
  onOpenIssue,
}: {
  cwd: string
  onOpenIssue: (id: string) => void
}) {
  const { t } = useTranslation()
  const now = useMinuteClock()
  const [weeks, setWeeks] = useState<number>(12)
  const request: ReportRequest = { nowMs: now, weeks }
  const query = useQuery({
    queryKey: ['beads', 'report', cwd, weeks, now],
    queryFn: async () => {
      const result = await commands.bdReport(cwd, request)
      if (result.status === 'ok') return result.data
      throw result.error
    },
    placeholderData: previous => previous,
  })
  const exporter = useMutation({
    mutationFn: async (file: string) => {
      const result = await commands.bdReportCsv(cwd, request, file)
      if (result.status === 'ok') return file
      throw result.error
    },
    onSuccess: file =>
      toast.success(t('beads.views.reports.exported', { file })),
    onError: error => toast.error(formatBdError(error)),
  })

  const exportCsv = async () => {
    const file = await saveDialog({
      defaultPath: 'collier-report.csv',
      filters: CSV_FILTER,
    })
    if (typeof file === 'string') exporter.mutate(file)
  }

  return (
    <section
      data-testid="reports-view"
      className="flex min-h-0 flex-1 flex-col gap-5 overflow-auto p-4"
    >
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" className="flex gap-1">
          {RANGES.map(n => (
            <Button
              key={n}
              size="sm"
              variant={weeks === n ? 'secondary' : 'ghost'}
              aria-pressed={weeks === n}
              data-testid={`reports-range-${n}`}
              onClick={() => setWeeks(n)}
            >
              {t('beads.views.reports.weeks', { count: n })}
            </Button>
          ))}
        </div>
        <Button
          size="sm"
          variant="ghost"
          className="ms-auto"
          data-testid="reports-export"
          disabled={!query.data || exporter.isPending}
          onClick={() => void exportCsv()}
        >
          {t('beads.views.reports.export')}
        </Button>
      </div>

      {query.isError ? (
        <ErrorNotice
          data-testid="reports-error"
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
        >
          {formatBdError(query.error)}
        </ErrorNotice>
      ) : null}
      {query.data ? (
        <ReportBody report={query.data} onOpenIssue={onOpenIssue} />
      ) : null}
    </section>
  )
}

function ReportBody({
  report,
  onOpenIssue,
}: {
  report: Report
  onOpenIssue: (id: string) => void
}) {
  const { t, i18n } = useTranslation()
  const days = (value: number | null | undefined) =>
    value === null || value === undefined
      ? '–'
      : t('beads.views.reports.days', {
          count: value,
          value: value.toLocaleString(i18n.language),
        })
  const done = report.weeks.reduce((sum, w) => sum + w.done, 0)

  return (
    <>
      <div className="flex flex-wrap gap-3" data-testid="reports-tiles">
        <Tile label={t('beads.views.reports.tile.done')} value={String(done)} />
        <Tile
          label={t('beads.views.reports.tile.median')}
          value={days(report.leadTime.medianDays)}
        />
        <Tile
          label={t('beads.views.reports.tile.p85')}
          value={days(report.leadTime.p85Days)}
        />
        <Tile
          label={t('beads.views.reports.tile.open')}
          value={String(report.open)}
        />
      </div>

      <Throughput report={report} />

      <section className={sectionClass}>
        <h3 className={headingClass}>{t('beads.views.reports.age.title')}</h3>
        <table data-testid="reports-age" className="w-fit text-xs">
          <thead className="text-[color:var(--muted-foreground)]">
            <tr>
              <th className="px-2 py-1 text-start font-normal">
                {t('beads.views.reports.age.priority')}
              </th>
              {AGE_KEYS.map(key => (
                <th key={key} className={`${cellClass} font-normal`}>
                  {t(`beads.views.reports.age.${key}`)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {report.openByPriority.map(row => (
              <tr key={row.priority}>
                <th className="px-2 py-1 text-start font-medium">
                  P{row.priority}
                </th>
                {row.buckets.map((n, i) => (
                  <td key={AGE_KEYS[i]} className={cellClass}>
                    {n === 0 ? '·' : n}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className={sectionClass}>
        <h3 className={headingClass}>{t('beads.views.reports.epics.title')}</h3>
        {report.epics.length === 0 ? (
          <p
            data-testid="reports-epics-empty"
            className="text-xs text-[color:var(--muted-foreground)]"
          >
            {t('beads.views.reports.epics.empty')}
          </p>
        ) : (
          <ul data-testid="reports-epics" className="flex flex-col gap-1">
            {report.epics.map(epic => {
              const share = Math.round((epic.closed / epic.total) * 100)
              return (
                <li key={epic.id} data-testid="reports-epic">
                  <button
                    type="button"
                    className="grid w-full grid-cols-[minmax(0,1fr)_10rem_5rem] items-center gap-3 rounded px-2 py-1 text-start text-ui hover:bg-[color:var(--accent)]"
                    onClick={() => onOpenIssue(epic.id)}
                  >
                    <span className="truncate">{epic.title}</span>
                    <span
                      className="h-2 overflow-hidden rounded-full bg-[color:var(--muted)]"
                      role="img"
                      aria-label={`${share} %`}
                    >
                      <span
                        className="block h-full rounded-full bg-[color:var(--primary)]"
                        style={{ width: `${share}%` }}
                      />
                    </span>
                    <span className="text-end text-xs tabular-nums text-[color:var(--muted-foreground)]">
                      {epic.closed}/{epic.total}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </section>
    </>
  )
}

function Tile({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-32 flex-col gap-0.5 rounded-[var(--radius)] border border-[color:var(--border)] px-3 py-2">
      <span className="text-2xs text-[color:var(--muted-foreground)]">
        {label}
      </span>
      <span className="text-xl font-semibold tabular-nums">{value}</span>
    </div>
  )
}

function Throughput({ report }: { report: Report }) {
  const { t, i18n } = useTranslation()
  const max = Math.max(1, ...report.weeks.map(w => w.done))
  const label = (start: string) =>
    new Date(`${start}T00:00:00Z`).toLocaleDateString(i18n.language, {
      day: 'numeric',
      month: 'short',
      timeZone: 'UTC',
    })

  return (
    <section className={sectionClass}>
      <h3 className={headingClass}>{t('beads.views.reports.throughput')}</h3>
      <div
        data-testid="reports-chart"
        aria-hidden="true"
        className="flex h-32 items-end gap-[2px] border-b border-[color:var(--border)]"
      >
        {report.weeks.map(w => (
          <div
            key={w.start}
            className="flex h-full min-w-2 flex-1 items-end"
            title={t('beads.views.reports.bar', {
              week: label(w.start),
              done: w.done,
              created: w.created,
            })}
          >
            <div
              className="w-full rounded-t-[4px] bg-[color:var(--primary)]"
              style={{ height: `${(w.done / max) * 100}%` }}
            />
          </div>
        ))}
      </div>
      <table data-testid="reports-weeks" className="w-fit text-xs">
        <thead className="text-[color:var(--muted-foreground)]">
          <tr>
            <th className="px-2 py-1 text-start font-normal">
              {t('beads.views.reports.week')}
            </th>
            <th className={`${cellClass} font-normal`}>
              {t('beads.views.reports.created')}
            </th>
            <th className={`${cellClass} font-normal`}>
              {t('beads.views.reports.done')}
            </th>
          </tr>
        </thead>
        <tbody>
          {[...report.weeks].reverse().map(w => (
            <tr key={w.start} data-testid="reports-week">
              <th className="px-2 py-1 text-start font-normal">
                {label(w.start)}
              </th>
              <td className={cellClass}>{w.created}</td>
              <td className={cellClass}>{w.done}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}
