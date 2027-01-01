/**
 * AuditActivity — the «Agent log» tab of Activity (wave 2027 C3).
 * Reads bd's audit sidecar `.beads/interactions.jsonl`: who changed
 * status, assignee or priority, who claimed what, and the model and
 * tool calls agents record with `bd audit record`. Filters by actor
 * and kind; rows open the issue.
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { Bot } from 'lucide-react'
import { EmptyState, VirtualRows } from '@/components/atoms'
import { ActivityDayHeader } from './ActivityDayHeader'
import { Button } from '@/components/ui/button'
import type { AuditEntry } from '@/lib/bindings'
import { formatBdError } from '@/lib/error-format'
import { selectStyle } from '@/lib/form-styles'
import { statusLabel } from '@/lib/issue-labels'
import { useAuditLog, useEnableAudit } from '@/hooks/useAuditLog'
import { dayRows } from '@/lib/journal-rows'
import { ErrorNotice } from '@/components/atoms/ErrorNotice'
import { LoadingRows } from '@/components/atoms/LoadingRows'

const KNOWN_KINDS = [
  'field_change',
  'claimed',
  'llm_call',
  'tool_call',
  'label',
] as const

const KNOWN_FIELDS = new Set(['status', 'assignee', 'priority'])

function kindLabel(t: TFunction, kind: string): string {
  return (KNOWN_KINDS as readonly string[]).includes(kind)
    ? t(`beads.views.activity.audit.kind.${kind}`)
    : kind
}

function fieldValue(
  t: TFunction,
  field: string,
  value: string | null | undefined
) {
  if (value == null) return t('beads.views.activity.none')
  if (field === 'status') return statusLabel(t, value)
  if (field === 'priority' && /^\d$/.test(value)) return `P${value}`
  return value
}

/** One line on what the entry did. */
function describeAudit(t: TFunction, entry: AuditEntry): string {
  switch (entry.kind) {
    case 'field_change':
      if (entry.field) {
        return t('beads.views.activity.audit.change', {
          field: KNOWN_FIELDS.has(entry.field)
            ? t(`beads.views.activity.audit.field.${entry.field}`)
            : entry.field,
          from: fieldValue(t, entry.field, entry.oldValue),
          to: fieldValue(t, entry.field, entry.newValue),
        })
      }
      break
    case 'tool_call': {
      const tool = entry.toolName ?? ''
      if (entry.error) return `${tool} · ${entry.error}`
      if (entry.exitCode != null) {
        return t('beads.views.activity.audit.exit', {
          tool,
          code: entry.exitCode,
        })
      }
      return tool
    }
    case 'llm_call':
      return [entry.model, entry.text].filter(Boolean).join(' · ')
  }
  return entry.text ?? entry.error ?? ''
}

export function AuditActivity({
  cwd,
  onOpenIssue,
}: {
  cwd: string
  onOpenIssue: (id: string) => void
}) {
  const { t, i18n } = useTranslation()
  const log = useAuditLog(cwd)
  const enable = useEnableAudit(cwd)
  const [actor, setActor] = useState('')
  const [kind, setKind] = useState('')

  if (log.isError) {
    return (
      <ErrorNotice
        data-testid="audit-error"
        onRetry={() => void log.refetch()}
        retrying={log.isFetching}
      >
        {formatBdError(log.error)}
      </ErrorNotice>
    )
  }
  const page = log.data
  if (!page) return <LoadingRows data-testid="audit-loading" />

  const actors = [
    ...new Set(
      page.entries.map(e => e.actor).filter((a): a is string => Boolean(a))
    ),
  ].sort()
  const kinds = [...new Set(page.entries.map(e => e.kind))].sort()
  const shown = page.entries.filter(
    e => (actor === '' || e.actor === actor) && (kind === '' || e.kind === kind)
  )
  const rows = dayRows(shown, i18n.language, e => e.createdAt)

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {page.enabled ? (
        <p className="text-xs text-[color:var(--muted-foreground)]">
          {t('beads.views.activity.audit.hint')}
        </p>
      ) : (
        <div
          data-testid="audit-off"
          className="flex flex-col gap-2 rounded-[var(--radius)] border border-[color:var(--border)] p-3"
        >
          <p className="text-xs">{t('beads.views.activity.audit.off')}</p>
          <div>
            <Button
              size="sm"
              data-testid="audit-enable"
              disabled={enable.isPending}
              onClick={() => enable.mutate()}
            >
              {t('beads.views.activity.audit.enable')}
            </Button>
          </div>
          {enable.error ? (
            <p
              role="alert"
              data-testid="audit-enable-error"
              className="text-xs text-[color:var(--danger)]"
            >
              {formatBdError(enable.error)}
            </p>
          ) : null}
        </div>
      )}

      {page.entries.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <select
            data-testid="audit-actor"
            aria-label={t('beads.views.activity.audit.actor')}
            value={actor}
            onChange={e => setActor(e.target.value)}
            style={selectStyle}
          >
            <option value="">
              {t('beads.views.activity.audit.allActors')}
            </option>
            {actors.map(a => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
          <select
            data-testid="audit-kind"
            aria-label={t('beads.views.activity.audit.kindFilter')}
            value={kind}
            onChange={e => setKind(e.target.value)}
            style={selectStyle}
          >
            <option value="">{t('beads.views.activity.audit.allKinds')}</option>
            {kinds.map(k => (
              <option key={k} value={k}>
                {kindLabel(t, k)}
              </option>
            ))}
          </select>
          {page.truncated ? (
            <span
              data-testid="audit-truncated"
              className="text-2xs text-[color:var(--muted-foreground)]"
            >
              {t('beads.views.activity.audit.truncated', {
                count: page.entries.length,
              })}
            </span>
          ) : null}
        </div>
      ) : null}

      {page.enabled && shown.length === 0 ? (
        <EmptyState
          data-testid="audit-empty"
          icon={Bot}
          title={t('beads.views.activity.audit.empty.title')}
          body={t('beads.views.activity.audit.empty.body')}
        />
      ) : null}

      <VirtualRows
        testid="audit-list"
        rows={rows}
        rowKey={row =>
          row.kind === 'day' ? `day:${row.label}` : `id:${row.entry.id}`
        }
        estimate={row => (row.kind === 'day' ? 28 : 38)}
        holdReadingPoint
        renderRow={row =>
          row.kind === 'day' ? (
            <ActivityDayHeader label={row.label} count={row.count} />
          ) : (
            <AuditRow
              entry={row.entry}
              summary={describeAudit(t, row.entry)}
              time={new Date(row.entry.createdAt).toLocaleTimeString(
                i18n.language,
                { hour: '2-digit', minute: '2-digit' }
              )}
              kind={kindLabel(t, row.entry.kind)}
              noActor={t('beads.views.activity.journal.noActor')}
              onOpenIssue={onOpenIssue}
            />
          )
        }
      />
    </div>
  )
}

function AuditRow({
  entry,
  summary,
  time,
  kind,
  noActor,
  onOpenIssue,
}: {
  entry: AuditEntry
  summary: string
  time: string
  kind: string
  noActor: string
  onOpenIssue: (id: string) => void
}) {
  const issueId = entry.issueId
  const failed = Boolean(entry.error) || (entry.exitCode ?? 0) !== 0
  return (
    <button
      type="button"
      data-testid={`audit-item-${entry.id}`}
      data-kind={entry.kind}
      disabled={!issueId}
      title={summary}
      onClick={() => issueId && onOpenIssue(issueId)}
      className="flex w-full min-w-0 items-center gap-3 rounded-[var(--radius)] border border-[color:var(--border)] px-3 py-2 text-left hover:bg-[color:var(--sidebar-accent)] disabled:hover:bg-transparent"
    >
      <span className="w-14 shrink-0 whitespace-nowrap text-2xs tabular-nums text-[color:var(--muted-foreground)]">
        {time}
      </span>
      <span className="shrink-0 font-mono text-2xs text-[color:var(--muted-foreground)]">
        {issueId ?? '—'}
      </span>
      <span className="shrink-0 rounded-full bg-[color:var(--surface-high)] px-2 text-2xs">
        {kind}
      </span>
      <span
        className={
          failed
            ? 'min-w-0 flex-1 truncate text-ui text-[color:var(--danger)]'
            : 'min-w-0 flex-1 truncate text-ui'
        }
      >
        {summary}
      </span>
      <span
        data-testid="audit-actor-name"
        className="max-w-[20%] shrink-0 truncate text-2xs font-medium"
      >
        {entry.actor ?? noActor}
      </span>
    </button>
  )
}
