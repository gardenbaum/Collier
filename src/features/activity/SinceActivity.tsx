/**
 * SinceActivity — the «Since last visit» tab of Activity (wave
 * «Collier verbindet», package 3). Compares the workspace now with the
 * commit the reader last marked as seen (`bd diff <bookmark> HEAD`), so
 * it also shows what a sync or a colleague changed while Collier was
 * closed. The bookmark lives in localStorage (`since-bookmark.ts`).
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { useQuery } from '@tanstack/react-query'
import { Bookmark } from 'lucide-react'
import { EmptyState } from '@/components/atoms'
import { Button } from '@/components/ui/button'
import { commands } from '@/lib/tauri-bindings'
import type { FieldChange, IssueDiff } from '@/lib/bindings'
import { formatBdError } from '@/lib/error-format'
import { statusLabel } from '@/lib/issue-labels'
import {
  readSinceBookmark,
  writeSinceBookmark,
  type SinceBookmark,
} from '@/lib/since-bookmark'
import { ErrorNotice } from '@/components/atoms/ErrorNotice'
import { LoadingRows } from '@/components/atoms/LoadingRows'

function formatDate(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString()
}

function describeChange(t: TFunction, change: FieldChange): string {
  const label = t(`beads.history.field.${change.field}`)
  if (change.field === 'priority') {
    return `${label}: P${change.old ?? '?'} → P${change.new ?? '?'}`
  }
  if (change.field === 'status') {
    const show = (v: string | null | undefined) =>
      v ? statusLabel(t, v) : t('beads.history.unset')
    return `${label}: ${show(change.old)} → ${show(change.new)}`
  }
  return label
}

export function SinceActivity({
  cwd,
  onOpenIssue,
}: {
  cwd: string
  onOpenIssue: (id: string) => void
}) {
  const { t } = useTranslation()
  const [bookmark, setBookmark] = useState(() => readSinceBookmark(cwd))
  const query = useQuery({
    queryKey: ['beads', 'since', cwd, bookmark?.hash ?? null],
    queryFn: async () => {
      const result = await commands.bdChangesSince(cwd, bookmark?.hash ?? null)
      if (result.status === 'ok') return result.data
      throw result.error
    },
  })

  const markSeen = () => {
    const head = query.data?.head
    if (!head) return
    const next: SinceBookmark = { hash: head, at: new Date().toISOString() }
    writeSinceBookmark(cwd, next)
    setBookmark(next)
  }

  if (query.isError) {
    return (
      <ErrorNotice
        data-testid="since-error"
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
      >
        {formatBdError(query.error)}
      </ErrorNotice>
    )
  }
  if (!query.data) {
    return <LoadingRows data-testid="since-loading" />
  }

  const changes = query.data.changes
  const canMark = Boolean(query.data.head) && query.data.head !== bookmark?.hash

  return (
    <div
      data-testid="since-activity"
      className="flex min-h-0 flex-1 flex-col gap-3"
    >
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-[color:var(--muted-foreground)]">
          {bookmark
            ? t('beads.views.activity.since.hint', {
                date: formatDate(bookmark.at) || bookmark.hash.slice(0, 8),
              })
            : t('beads.views.activity.since.noBookmark')}
        </p>
        <Button
          size="sm"
          variant={bookmark ? 'ghost' : 'secondary'}
          data-testid="since-mark-seen"
          disabled={!canMark}
          onClick={markSeen}
        >
          {t('beads.views.activity.since.markSeen')}
        </Button>
      </div>

      {bookmark && changes.length === 0 ? (
        <EmptyState
          data-testid="since-empty"
          icon={Bookmark}
          title={t('beads.views.activity.since.empty.title')}
          body={t('beads.views.activity.since.empty.body')}
        />
      ) : null}

      {changes.length > 0 ? (
        <ul
          data-testid="since-list"
          className="flex min-h-0 flex-col gap-1 overflow-auto"
        >
          {changes.map(diff => (
            <SinceRow
              key={diff.issueId}
              diff={diff}
              onOpenIssue={onOpenIssue}
            />
          ))}
        </ul>
      ) : null}
    </div>
  )
}

function SinceRow({
  diff,
  onOpenIssue,
}: {
  diff: IssueDiff
  onOpenIssue: (id: string) => void
}) {
  const { t } = useTranslation()
  const details =
    diff.kind === 'modified'
      ? diff.changes.map(change => describeChange(t, change)).join(' · ')
      : ''
  const body = (
    <>
      <span className="font-mono text-2xs text-[color:var(--muted-foreground)]">
        {diff.issueId}
      </span>
      <span className="font-medium">{diff.title ?? diff.issueId}</span>
      <span className="text-xs text-[color:var(--muted-foreground)]">
        {t(`beads.views.activity.since.kind.${diff.kind}`)}
        {details ? ` · ${details}` : ''}
      </span>
    </>
  )
  return (
    <li
      data-testid="since-row"
      data-issue-id={diff.issueId}
      data-kind={diff.kind}
    >
      {diff.kind === 'removed' ? (
        <div className="flex flex-wrap items-baseline gap-2 px-2 py-1 text-ui line-through">
          {body}
        </div>
      ) : (
        <button
          type="button"
          className="flex w-full flex-wrap items-baseline gap-2 rounded px-2 py-1 text-start text-ui hover:bg-[color:var(--accent)]"
          onClick={() => onOpenIssue(diff.issueId)}
        >
          {body}
        </button>
      )}
    </li>
  )
}
