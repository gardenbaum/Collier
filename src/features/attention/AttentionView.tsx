/**
 * AttentionView — «Braucht dich»: everything in the workspace that
 * waits for the user, in one list (see `src/lib/attention.ts` for
 * the rules). Sync problems open the sync view; gates and issues
 * open their detail drawer. The full gate list stays one click away
 * ("All gates"). Rows are virtualized (Collier-Native-01, E03).
 */
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import {
  AlertTriangle,
  CheckCircle2,
  Hourglass,
  CalendarClock,
  OctagonPause,
  Timer,
  ArrowRight,
  MessageCircleQuestion,
} from 'lucide-react'
import { EmptyState, VirtualRows } from '@/components/atoms'
import { Button } from '@/components/ui/button'
import type { AttentionItem } from '@/lib/attention'
import { overdueText } from '@/lib/schedule'
import { useAttention } from '@/hooks/useAttention'
import { useRules } from '@/services/preferences'
import { useWorkspaceStore } from '@/store/workspace-store'
import { formatBdError } from '@/lib/error-format'
import { formatUntouched } from '@/lib/untouched-format'
import { HumanAnswer } from './HumanAnswer'
import { ErrorNotice } from '@/components/atoms/ErrorNotice'
import { LoadingRows } from '@/components/atoms/LoadingRows'

export interface AttentionViewProps {
  cwd: string
  onOpenIssue: (id: string) => void
}

export function AttentionView({ cwd, onOpenIssue }: AttentionViewProps) {
  const { t } = useTranslation()
  const { items, isLoading, error } = useAttention(cwd)
  const rules = useRules()
  const openView = (view: 'sync' | 'gates') =>
    useWorkspaceStore.getState().setActiveView(view)

  return (
    <section
      data-testid="attention-view"
      aria-busy={isLoading}
      className="flex min-h-0 flex-1 flex-col gap-3 p-4"
    >
      <div className="flex items-center justify-between gap-2">
        {rules !== undefined ? (
          <p className="text-xs text-[color:var(--muted-foreground)]">
            {t('beads.views.attention.rules', {
              blocked: rules.stale_blocked_days,
              hours: rules.orphan_hours,
            })}
          </p>
        ) : (
          <span />
        )}
        {/* Outlined with an arrow so it reads as a way to another view,
            not as a heading beside the rules. */}
        <Button
          size="sm"
          variant="outline"
          className="shrink-0"
          data-testid="attention-all-gates"
          onClick={() => openView('gates')}
        >
          {t('beads.views.attention.allGates')}
          <ArrowRight aria-hidden="true" />
        </Button>
      </div>

      {isLoading ? <LoadingRows data-testid="attention-loading" /> : null}

      {error != null ? (
        <ErrorNotice data-testid="attention-error">
          {t('beads.views.attention.loadFailed', {
            error: formatBdError(error),
          })}
        </ErrorNotice>
      ) : null}

      {!isLoading && error == null && items.length === 0 ? (
        <EmptyState
          data-testid="attention-empty"
          icon={CheckCircle2}
          title={t('beads.views.attention.empty.title')}
          body={t('beads.views.attention.empty.body')}
        />
      ) : null}

      <VirtualRows
        testid="attention-list"
        rows={items}
        rowKey={itemKey}
        estimate={() => 38}
        renderRow={item =>
          item.kind === 'sync' ? (
            <Row
              testid="attention-item-sync"
              kind="sync"
              icon={
                <AlertTriangle className="size-4 text-[color:var(--danger)]" />
              }
              title={t(`beads.sync.lastRun.${item.record.outcome}`, {
                time: new Date(item.record.at).toLocaleTimeString(),
              })}
              meta={item.record.message}
              onClick={() => openView('sync')}
            />
          ) : item.kind === 'human' ? (
            <HumanAnswer
              cwd={cwd}
              id={item.issue.id}
              row={
                <Row
                  testid={`attention-item-${item.issue.id}`}
                  kind="human"
                  icon={kindIcon('human')}
                  id={item.issue.id}
                  title={item.issue.title}
                  meta={itemMeta(t, item)}
                  onClick={() => onOpenIssue(item.issue.id)}
                />
              }
            />
          ) : (
            <Row
              testid={`attention-item-${item.issue.id}`}
              kind={item.kind}
              icon={kindIcon(item.kind)}
              id={item.issue.id}
              title={item.issue.title}
              meta={itemMeta(t, item)}
              onClick={() => onOpenIssue(item.issue.id)}
            />
          )
        }
      />
    </section>
  )
}

type IssueItem = Exclude<AttentionItem, { kind: 'sync' }>

function itemMeta(t: TFunction, item: IssueItem): string {
  if (item.kind === 'gate') return t('beads.views.attention.gate')
  if (item.kind === 'blocked') {
    return t('beads.views.attention.blocked', { count: item.days })
  }
  if (item.kind === 'overdue') {
    return overdueText(t, item.days)
  }
  if (item.kind === 'human') {
    if (item.hours === 0) return t('beads.views.attention.human.waitingNew')
    return item.hours < 48
      ? t('beads.views.attention.human.waitingHours', { count: item.hours })
      : t('beads.views.attention.human.waitingDays', {
          count: Math.floor(item.hours / 24),
        })
  }
  return formatUntouched(t, item.hours)
}

function itemKey(item: AttentionItem): string {
  return item.kind === 'sync' ? 'sync' : `${item.kind}:${item.issue.id}`
}

function kindIcon(kind: IssueItem['kind']): ReactNode {
  const cls = 'size-4 text-[color:var(--muted-foreground)]'
  if (kind === 'gate') return <Hourglass className={cls} />
  if (kind === 'blocked') return <OctagonPause className={cls} />
  if (kind === 'overdue') return <CalendarClock className={cls} />
  if (kind === 'human')
    return (
      <MessageCircleQuestion className="size-4 text-[color:var(--primary)]" />
    )
  return <Timer className={cls} />
}

interface RowProps {
  testid: string
  kind: AttentionItem['kind']
  icon: ReactNode
  id?: string
  title: string
  meta: string
  onClick: () => void
}

function Row({ testid, kind, icon, id, title, meta, onClick }: RowProps) {
  return (
    <button
      type="button"
      data-testid={testid}
      data-kind={kind}
      onClick={onClick}
      className="flex w-full min-w-0 items-center gap-3 rounded-[var(--radius)] border border-[color:var(--border)] px-3 py-2 text-left hover:bg-[color:var(--sidebar-accent)]"
    >
      <span aria-hidden="true" className="shrink-0">
        {icon}
      </span>
      {id !== undefined ? (
        <span className="shrink-0 font-mono text-2xs text-[color:var(--muted-foreground)]">
          {id}
        </span>
      ) : null}
      <span className="min-w-0 flex-1 truncate text-ui">{title}</span>
      <span className="max-w-[40%] shrink-0 truncate text-2xs text-[color:var(--muted-foreground)]">
        {meta}
      </span>
    </button>
  )
}
