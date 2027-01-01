/**
 * DuplicatesView — similar open issues for review (wave «Zeit und
 * Aufräumen», package 3).
 *
 * `bd find-duplicates` compares titles and descriptions token by
 * token and returns candidate pairs, strongest first. For each pair
 * the user closes one side as a duplicate of the other
 * (`bd duplicate --of`) or hides the pair for this session.
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { CopyCheck } from 'lucide-react'
import { EmptyState, VirtualRows } from '@/components/atoms'
import type { DuplicatePair } from '@/lib/bindings'
import { commands } from '@/lib/tauri-bindings'
import { formatBdError } from '@/lib/error-format'
import { useCloseAsReplaced } from '@/hooks/useCloseAsReplaced'
import { ErrorNotice } from '@/components/atoms/ErrorNotice'
import { LoadingRows } from '@/components/atoms/LoadingRows'

export interface DuplicatesViewProps {
  cwd: string
  onOpenIssue: (id: string) => void
}

/** Similarity thresholds offered; bd's default is 0.5. */
const THRESHOLDS = [0.3, 0.5, 0.7] as const

const pairKey = (pair: DuplicatePair) => `${pair.aId}|${pair.bId}`

export function DuplicatesView({ cwd, onOpenIssue }: DuplicatesViewProps) {
  const { t } = useTranslation()
  const [threshold, setThreshold] = useState<number>(0.5)
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set())
  const query = useQuery({
    queryKey: ['beads', 'duplicates', cwd, threshold],
    queryFn: async () => {
      const result = await commands.bdFindDuplicates(cwd, threshold)
      if (result.status === 'ok') return result.data
      throw result.error
    },
  })
  const mutation = useCloseAsReplaced()
  const pairs = (query.data ?? []).filter(p => !hidden.has(pairKey(p)))

  const hide = (pair: DuplicatePair) =>
    setHidden(prev => new Set(prev).add(pairKey(pair)))

  const markDuplicate = (pair: DuplicatePair, id: string, other: string) => {
    mutation.mutate(
      { cwd, id, other, kind: 'duplicate' },
      {
        onSuccess: () => {
          hide(pair)
          toast.success(t('beads.replace.done.duplicate', { id, other }))
        },
        onError: error => toast.error(formatBdError(error)),
      }
    )
  }

  const button =
    'shrink-0 rounded-[var(--radius)] border border-[color:var(--border)] px-2 py-0.5 text-2xs hover:bg-[color:var(--sidebar-accent)] disabled:opacity-50'
  const issueLink = (id: string, title: string) => (
    <button
      type="button"
      onClick={() => onOpenIssue(id)}
      className="flex min-w-0 items-baseline gap-2 text-left hover:underline"
    >
      <span className="shrink-0 font-mono text-2xs text-[color:var(--muted-foreground)]">
        {id}
      </span>
      <span className="truncate text-ui">{title}</span>
    </button>
  )

  const renderRow = (pair: DuplicatePair) => (
    <div
      data-testid={`duplicate-pair-${pair.aId}-${pair.bId}`}
      className="flex flex-col gap-1 rounded-[var(--radius)] border border-[color:var(--border)] px-3 py-2"
    >
      <div className="flex items-center gap-2">
        <span
          data-testid="duplicate-similarity"
          className="shrink-0 font-mono text-2xs text-[color:var(--muted-foreground)]"
        >
          {Math.round((pair.similarity ?? 0) * 100)}%
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          {issueLink(pair.aId, pair.aTitle)}
          {issueLink(pair.bId, pair.bTitle)}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          data-testid="duplicate-mark-a"
          disabled={mutation.isPending}
          onClick={() => markDuplicate(pair, pair.aId, pair.bId)}
          className={button}
        >
          {t('beads.views.duplicates.markAs', {
            id: pair.aId,
            other: pair.bId,
          })}
        </button>
        <button
          type="button"
          data-testid="duplicate-mark-b"
          disabled={mutation.isPending}
          onClick={() => markDuplicate(pair, pair.bId, pair.aId)}
          className={button}
        >
          {t('beads.views.duplicates.markAs', {
            id: pair.bId,
            other: pair.aId,
          })}
        </button>
        <button
          type="button"
          data-testid="duplicate-hide"
          onClick={() => hide(pair)}
          className={button}
        >
          {t('beads.views.duplicates.hide')}
        </button>
      </div>
    </div>
  )

  return (
    <section
      data-testid="duplicates-view"
      aria-busy={query.isLoading}
      className="flex min-h-0 flex-1 flex-col gap-3 p-4"
    >
      <div className="flex flex-wrap items-center gap-3">
        <p className="flex-1 text-xs text-[color:var(--muted-foreground)]">
          {t('beads.views.duplicates.hint')}
        </p>
        <label className="flex items-center gap-2 text-xs">
          {t('beads.views.duplicates.threshold')}
          <select
            data-testid="duplicates-threshold"
            value={threshold}
            onChange={e => setThreshold(Number(e.target.value))}
            className="rounded-[var(--radius)] border border-[color:var(--border)] bg-transparent px-1 py-0.5"
          >
            {THRESHOLDS.map(v => (
              <option key={v} value={v}>
                {t(
                  `beads.views.duplicates.thresholds.${String(Math.round(v * 10))}`
                )}
              </option>
            ))}
          </select>
        </label>
      </div>
      {query.isLoading ? (
        <LoadingRows data-testid="duplicates-loading" />
      ) : null}

      {query.isError ? (
        <ErrorNotice
          data-testid="duplicates-error"
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
        >
          {formatBdError(query.error)}
        </ErrorNotice>
      ) : null}
      {query.isSuccess && pairs.length === 0 ? (
        <EmptyState
          data-testid="duplicates-empty"
          icon={CopyCheck}
          title={t('beads.views.duplicates.empty.title')}
          body={t('beads.views.duplicates.empty.body')}
        />
      ) : (
        <VirtualRows
          testid="duplicates-list"
          rows={pairs}
          rowKey={pairKey}
          estimate={() => 96}
          gap={8}
          renderRow={renderRow}
        />
      )}
    </section>
  )
}
