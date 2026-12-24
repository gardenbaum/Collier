/**
 * «Origin» tab of the issue detail (wave «Collier verbindet»,
 * package 2): the commits, pull requests and branches bound to the
 * issue (`bd provenance log`), and a form to add one
 * (`bd provenance record`, idempotent). Short SHAs are resolved in
 * the workspace's git repository.
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { openUrl } from '@tauri-apps/plugin-opener'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import type { ProvenanceEvent, ProvenanceKind, RefKind } from '@/lib/bindings'
import { formatBdError } from '@/lib/error-format'
import { logger } from '@/lib/logger'
import {
  shortRef,
  useProvenanceLog,
  useRecordProvenance,
} from '@/hooks/useProvenance'

const KINDS: readonly ProvenanceKind[] = ['commit', 'land', 'used', 'handoff']
const REF_KINDS: readonly RefKind[] = [
  'git_sha',
  'pr',
  'branch',
  'work_id',
  'transcript',
]

const fieldClass =
  'h-7 rounded-[var(--radius)] border border-[color:var(--border)] bg-transparent px-2 text-[12px]'

function open(url: string) {
  openUrl(url).catch((err: unknown) => {
    logger.error('opening a provenance link failed', { err, url })
  })
}

function Reference({ event }: { event: ProvenanceEvent }) {
  if (!event.reference) return null
  const text = shortRef(event.reference, event.refKind)
  if (/^https?:\/\//.test(event.reference)) {
    const url = event.reference
    return (
      <a
        href={url}
        className="underline"
        onClick={e => {
          e.preventDefault()
          open(url)
        }}
      >
        {text}
      </a>
    )
  }
  return (
    <code title={event.reference} className="text-[12px]">
      {text}
    </code>
  )
}

export function ProvenanceTab({
  cwd,
  issueId,
}: {
  cwd: string
  issueId: string
}) {
  const { t, i18n } = useTranslation()
  const log = useProvenanceLog(cwd, issueId, true)
  const events = log.data ?? []
  return (
    <div data-testid="provenance-tab" className="flex flex-col gap-3">
      <p className="text-[12px] text-[color:var(--muted-foreground)]">
        {t('beads.provenance.hint')}
      </p>
      {log.isError ? (
        <p role="alert" data-testid="provenance-error" className="text-[12px]">
          {formatBdError(log.error)}
        </p>
      ) : null}
      {log.isLoading ? (
        <p className="text-[12px]">{t('beads.issueDetail.loading')}</p>
      ) : null}
      {log.isSuccess && events.length === 0 ? (
        <p data-testid="provenance-empty" className="text-[12px]">
          {t('beads.provenance.empty')}
        </p>
      ) : null}
      {events.length > 0 ? (
        <ul data-testid="provenance-list" className="flex flex-col gap-1">
          {events.map(event => (
            <li
              key={event.id}
              data-testid="provenance-row"
              className="flex flex-wrap items-baseline gap-2 text-[12px]"
            >
              <span className="font-medium">
                {t(`beads.provenance.kind.${event.kind}`, {
                  defaultValue: event.kind,
                })}
              </span>
              <Reference event={event} />
              <span className="text-[color:var(--muted-foreground)]">
                {[
                  event.source,
                  event.actor,
                  event.createdAt
                    ? new Date(event.createdAt).toLocaleString(i18n.language)
                    : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <RecordForm key={issueId} cwd={cwd} issueId={issueId} />
    </div>
  )
}

function RecordForm({ cwd, issueId }: { cwd: string; issueId: string }) {
  const { t } = useTranslation()
  const [kind, setKind] = useState<ProvenanceKind>('commit')
  const [refKind, setRefKind] = useState<RefKind | 'auto'>('auto')
  const [reference, setReference] = useState('')
  const record = useRecordProvenance(cwd, issueId)
  return (
    <form
      data-testid="provenance-form"
      className="flex flex-col gap-2 border-t border-[color:var(--border)] pt-3"
      onSubmit={event => {
        event.preventDefault()
        if (!reference.trim()) return
        record.mutate(
          { kind, reference, refKind: refKind === 'auto' ? null : refKind },
          {
            onSuccess: outcome => {
              setReference('')
              if (outcome.inserted) toast.success(t('beads.provenance.added'))
              else toast.info(t('beads.provenance.already'))
            },
          }
        )
      }}
    >
      <div className="flex flex-wrap items-center gap-2 text-[12px]">
        <select
          aria-label={t('beads.provenance.kindLabel')}
          data-testid="provenance-kind"
          className={fieldClass}
          value={kind}
          onChange={e => setKind(e.target.value as ProvenanceKind)}
        >
          {KINDS.map(k => (
            <option key={k} value={k}>
              {t(`beads.provenance.kind.${k}`)}
            </option>
          ))}
        </select>
        <input
          aria-label={t('beads.provenance.refLabel')}
          data-testid="provenance-ref"
          className={`${fieldClass} min-w-0 flex-1`}
          placeholder={t('beads.provenance.refPlaceholder')}
          value={reference}
          onChange={e => setReference(e.target.value)}
        />
        <select
          aria-label={t('beads.provenance.refKindLabel')}
          data-testid="provenance-ref-kind"
          className={fieldClass}
          value={refKind}
          onChange={e => setRefKind(e.target.value as RefKind | 'auto')}
        >
          <option value="auto">{t('beads.provenance.refKind.auto')}</option>
          {REF_KINDS.map(k => (
            <option key={k} value={k}>
              {t(`beads.provenance.refKind.${k}`)}
            </option>
          ))}
        </select>
        <Button
          size="sm"
          type="submit"
          data-testid="provenance-add"
          disabled={!reference.trim() || record.isPending}
        >
          {t('beads.provenance.add')}
        </Button>
      </div>
      {record.isError ? (
        <p
          role="alert"
          data-testid="provenance-add-error"
          className="text-[12px] text-[color:var(--danger)]"
        >
          {formatBdError(record.error)}
        </p>
      ) : null}
    </form>
  )
}
