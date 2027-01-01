/**
 * JournalActivity — the «History» tab of Activity (wave «Sicherheitsnetz
 * und Vorlagen», package 2). Reads bd's events journal, so it shows
 * changes from earlier sessions and by agents, with who made them.
 * The journal is opt-in and records only what this clone changed
 * (a pull is not journaled); the view says both.
 */
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { History } from 'lucide-react'
import { EmptyState, VirtualRows } from '@/components/atoms'
import { ActivityDayHeader } from './ActivityDayHeader'
import { Button } from '@/components/ui/button'
import type { JournalEntry } from '@/lib/bindings'
import { formatBdError } from '@/lib/error-format'
import { statusLabel } from '@/lib/issue-labels'
import { useEnableJournal, useJournal } from '@/hooks/useJournal'
import { dayRows } from '@/lib/journal-rows'
import { ErrorNotice } from '@/components/atoms/ErrorNotice'
import { LoadingRows } from '@/components/atoms/LoadingRows'

const KNOWN_OPS = new Set([
  'create',
  'update',
  'close',
  'reopen',
  'delete',
  'claim',
  'comment',
  'dep_add',
  'dep_remove',
  'label_add',
  'label_remove',
])

function describe(t: TFunction, entry: JournalEntry): string {
  const op = KNOWN_OPS.has(entry.op)
    ? t(`beads.views.activity.journal.op.${entry.op}`)
    : entry.op
  if (entry.op === 'comment' && entry.comment) return `${op}: ${entry.comment}`
  if ((entry.op === 'update' || entry.op === 'claim') && entry.status) {
    return `${op} · ${statusLabel(t, entry.status)}`
  }
  return op
}

export function JournalActivity({
  cwd,
  onOpenIssue,
}: {
  cwd: string
  onOpenIssue: (id: string) => void
}) {
  const { t, i18n } = useTranslation()
  const journal = useJournal(cwd)
  const enable = useEnableJournal(cwd)
  const page = journal.data

  if (journal.isError) {
    return (
      <ErrorNotice
        data-testid="journal-error"
        onRetry={() => void journal.refetch()}
        retrying={journal.isFetching}
      >
        {formatBdError(journal.error)}
      </ErrorNotice>
    )
  }
  if (!page) return <LoadingRows data-testid="journal-loading" />

  const rows = dayRows(page.entries, i18n.language, e => e.at)
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {page.enabled ? (
        <p className="text-xs text-[color:var(--muted-foreground)]">
          {t('beads.views.activity.journal.hint')}
        </p>
      ) : (
        <div
          data-testid="journal-off"
          className="flex flex-col gap-2 rounded-[var(--radius)] border border-[color:var(--border)] p-3"
        >
          <p className="text-xs">{t('beads.views.activity.journal.off')}</p>
          <div>
            <Button
              size="sm"
              data-testid="journal-enable"
              disabled={enable.isPending}
              onClick={() => enable.mutate()}
            >
              {t('beads.views.activity.journal.enable')}
            </Button>
          </div>
          {enable.error ? (
            <p
              role="alert"
              data-testid="journal-enable-error"
              className="text-xs text-[color:var(--danger)]"
            >
              {formatBdError(enable.error)}
            </p>
          ) : null}
        </div>
      )}

      {page.enabled && page.entries.length === 0 ? (
        <EmptyState
          data-testid="journal-empty"
          icon={History}
          title={t('beads.views.activity.journal.empty.title')}
          body={t('beads.views.activity.journal.empty.body')}
        />
      ) : null}

      <VirtualRows
        testid="journal-list"
        rows={rows}
        rowKey={row =>
          row.kind === 'day' ? `day:${row.label}` : `seq:${row.entry.seq}`
        }
        estimate={row => (row.kind === 'day' ? 28 : 38)}
        holdReadingPoint
        renderRow={row =>
          row.kind === 'day' ? (
            <ActivityDayHeader label={row.label} count={row.count} />
          ) : (
            <button
              type="button"
              data-testid={`journal-item-${row.entry.seq}`}
              data-op={row.entry.op}
              disabled={row.entry.op === 'delete'}
              onClick={() => onOpenIssue(row.entry.issueId)}
              className="flex w-full min-w-0 items-center gap-3 rounded-[var(--radius)] border border-[color:var(--border)] px-3 py-2 text-left hover:bg-[color:var(--sidebar-accent)] disabled:hover:bg-transparent"
            >
              <span className="w-14 shrink-0 whitespace-nowrap text-2xs tabular-nums text-[color:var(--muted-foreground)]">
                {new Date(row.entry.at).toLocaleTimeString(i18n.language, {
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
              <span className="shrink-0 font-mono text-2xs text-[color:var(--muted-foreground)]">
                {row.entry.issueId}
              </span>
              <span className="min-w-0 flex-1 truncate text-ui">
                {row.entry.title}
              </span>
              <span className="max-w-[40%] shrink-0 truncate text-2xs text-[color:var(--muted-foreground)]">
                {describe(t, row.entry)}
              </span>
              <span
                data-testid="journal-actor"
                className="max-w-[20%] shrink-0 truncate text-2xs font-medium"
              >
                {row.entry.actor || t('beads.views.activity.journal.noActor')}
              </span>
            </button>
          )
        }
      />
    </div>
  )
}
