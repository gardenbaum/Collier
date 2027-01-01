/**
 * ActivityView — what changed in the workspace since Collier started
 * watching it, newest first and grouped by day (Collier wave «Ein
 * Datenbestand, ein Blick», package 4b). Entries come from the
 * watcher events (see `src/lib/activity.ts`); changes to one issue
 * within a few minutes collapse into one row.
 *
 * Day headers and entries are one virtualized sequence
 * (Collier-Native-01, E03); new entries arriving while the reader is
 * further down do not move the reading point.
 *
 * The «History» tab (wave «Sicherheitsnetz und Vorlagen», package 2)
 * reads bd's events journal instead: earlier sessions too, with the
 * actor (`JournalActivity`). «Since last visit» (wave «Collier
 * verbindet», package 3) diffs the workspace against a bookmark
 * (`SinceActivity`). «Agent log» (wave 2027 C3) reads bd's audit
 * sidecar with the actor of every change and agent call (`AuditActivity`).
 */
import { lazy, Suspense, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { CirclePlus, History, PencilLine, Trash2 } from 'lucide-react'
import { EmptyState, VirtualRows } from '@/components/atoms'
import { ActivityDayHeader } from './ActivityDayHeader'
import { Button } from '@/components/ui/button'
import {
  collapseActivity,
  type ActivityChange,
  type ActivityEntry,
} from '@/lib/activity'
import { statusLabel, typeLabel } from '@/lib/issue-labels'
import { useActivity, useActivityStore } from '@/store/activity-store'
import { JournalActivity } from './JournalActivity'
import { SinceActivity } from './SinceActivity'
import { SegmentedButton } from '../../components/beads/SegmentedButton'

// The agent log loads on first use (initial bundle budget).
const AuditActivity = lazy(() =>
  import('./AuditActivity').then(m => ({ default: m.AuditActivity }))
)

export interface ActivityViewProps {
  cwd: string
  onOpenIssue: (id: string) => void
}

type ActivityTab = 'session' | 'journal' | 'since' | 'audit'

export function ActivityView({ cwd, onOpenIssue }: ActivityViewProps) {
  const { t } = useTranslation()
  const [tab, setTab] = useState<ActivityTab>('session')
  const tabs: ActivityTab[] = ['session', 'journal', 'since', 'audit']

  return (
    <section
      data-testid="activity-view"
      className="flex min-h-0 flex-1 flex-col gap-3 p-4"
    >
      <div
        role="group"
        aria-label={t('beads.tabs.activity')}
        className="flex gap-1"
      >
        {tabs.map(id => (
          <SegmentedButton
            key={id}
            pressed={tab === id}
            testid={`activity-tab-${id}`}
            onClick={() => setTab(id)}
          >
            {t(`beads.views.activity.tab.${id}`)}
          </SegmentedButton>
        ))}
      </div>
      {tab === 'session' ? (
        <SessionActivity cwd={cwd} onOpenIssue={onOpenIssue} />
      ) : tab === 'journal' ? (
        <JournalActivity cwd={cwd} onOpenIssue={onOpenIssue} />
      ) : tab === 'since' ? (
        <SinceActivity key={cwd} cwd={cwd} onOpenIssue={onOpenIssue} />
      ) : (
        <Suspense fallback={null}>
          <AuditActivity cwd={cwd} onOpenIssue={onOpenIssue} />
        </Suspense>
      )}
    </section>
  )
}

function SessionActivity({ cwd, onOpenIssue }: ActivityViewProps) {
  const { t, i18n } = useTranslation()
  const entries = collapseActivity(useActivity(cwd))
  const rows = toRows(groupByDay(entries, i18n.language))

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[12px] text-[color:var(--muted-foreground)]">
          {t('beads.views.activity.hint')}
        </p>
        {entries.length > 0 ? (
          <Button
            size="sm"
            variant="ghost"
            data-testid="activity-clear"
            onClick={() => useActivityStore.getState().clear(cwd)}
          >
            {t('beads.views.activity.clear')}
          </Button>
        ) : null}
      </div>

      {entries.length === 0 ? (
        <EmptyState
          data-testid="activity-empty"
          icon={History}
          title={t('beads.views.activity.empty.title')}
          body={t('beads.views.activity.empty.body')}
        />
      ) : null}

      <VirtualRows
        testid="activity-list"
        rows={rows}
        rowKey={row =>
          row.kind === 'day' ? `day:${row.label}` : row.entry.key
        }
        estimate={row => (row.kind === 'day' ? 28 : 38)}
        holdReadingPoint
        renderRow={row =>
          row.kind === 'day' ? (
            <ActivityDayHeader label={row.label} count={row.count} />
          ) : (
            <ActivityRow
              entry={row.entry}
              summary={summarize(t, row.entry)}
              time={new Date(row.entry.at).toLocaleTimeString(i18n.language, {
                hour: '2-digit',
                minute: '2-digit',
              })}
              onOpen={
                row.entry.kind === 'deleted'
                  ? undefined
                  : () => onOpenIssue(row.entry.issueId)
              }
            />
          )
        }
      />
    </div>
  )
}

interface ActivityRowProps {
  entry: ActivityEntry
  summary: string
  time: string
  onOpen: (() => void) | undefined
}

function ActivityRow({ entry, summary, time, onOpen }: ActivityRowProps) {
  const Icon =
    entry.kind === 'created'
      ? CirclePlus
      : entry.kind === 'deleted'
        ? Trash2
        : PencilLine
  const content = (
    <>
      <span className="w-14 shrink-0 whitespace-nowrap text-[11px] tabular-nums text-[color:var(--muted-foreground)]">
        {time}
      </span>
      <Icon
        aria-hidden="true"
        className="size-4 shrink-0 text-[color:var(--muted-foreground)]"
      />
      <span className="shrink-0 font-mono text-[11px] text-[color:var(--muted-foreground)]">
        {entry.issueId}
      </span>
      <span className="min-w-0 flex-1 truncate text-[13px]">{entry.title}</span>
      <span className="max-w-[50%] shrink-0 truncate text-[11px] text-[color:var(--muted-foreground)]">
        {summary}
      </span>
    </>
  )
  const className =
    'flex w-full min-w-0 items-center gap-3 rounded-[var(--radius)] border border-[color:var(--border)] px-3 py-2 text-left'
  if (onOpen === undefined) {
    return (
      <div
        data-testid={`activity-item-${entry.issueId}`}
        data-kind={entry.kind}
        className={className}
      >
        {content}
      </div>
    )
  }
  return (
    <button
      type="button"
      data-testid={`activity-item-${entry.issueId}`}
      data-kind={entry.kind}
      onClick={onOpen}
      className={`${className} hover:bg-[color:var(--sidebar-accent)]`}
    >
      {content}
    </button>
  )
}

interface Day {
  label: string
  entries: ActivityEntry[]
}

type Row =
  | { kind: 'day'; label: string; count: number }
  | { kind: 'entry'; entry: ActivityEntry }

function toRows(days: readonly Day[]): Row[] {
  return days.flatMap((day): Row[] => [
    { kind: 'day', label: day.label, count: day.entries.length },
    ...day.entries.map((entry): Row => ({ kind: 'entry', entry })),
  ])
}

function groupByDay(entries: readonly ActivityEntry[], locale: string): Day[] {
  const days: Day[] = []
  for (const entry of entries) {
    const label = new Date(entry.at).toLocaleDateString(locale, {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
    })
    const last = days[days.length - 1]
    if (last?.label === label) last.entries.push(entry)
    else days.push({ label, entries: [entry] })
  }
  return days
}

function shown(t: TFunction, value: string | null): string {
  return value ?? t('beads.views.activity.none')
}

function describeChange(t: TFunction, change: ActivityChange): string {
  switch (change.field) {
    case 'labels':
      return [
        ...change.added.map(name => `+${name}`),
        ...change.removed.map(name => `−${name}`),
      ].join(' ')
    case 'details':
      return t('beads.views.activity.edited', {
        fields: change.names
          .map(name => t(`beads.views.activity.field.${name}`))
          .join(', '),
      })
    case 'title':
      return t('beads.views.activity.renamed')
    case 'status':
      return `${shown(t, change.from && statusLabel(t, change.from))} → ${shown(
        t,
        change.to && statusLabel(t, change.to)
      )}`
    case 'issue_type':
      return `${shown(t, change.from && typeLabel(t, change.from))} → ${shown(
        t,
        change.to && typeLabel(t, change.to)
      )}`
    default:
      return t(`beads.views.activity.change.${change.field}`, {
        from: shown(t, change.from),
        to: shown(t, change.to),
      })
  }
}

function summarize(t: TFunction, entry: ActivityEntry): string {
  if (entry.kind === 'created') return t('beads.views.activity.created')
  if (entry.kind === 'deleted') return t('beads.views.activity.deleted')
  if (entry.changes.length === 0) return t('beads.views.activity.changed')
  return entry.changes.map(change => describeChange(t, change)).join(' · ')
}
