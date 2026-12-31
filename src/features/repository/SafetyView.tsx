/**
 * SafetyView — «Backup and health» (wave «Sicherheitsnetz und
 * Vorlagen», package 1).
 *
 * - Backup: `bd backup sync` copies the whole Dolt database, history
 *   included, to a folder. The first backup asks for the folder
 *   (`bd backup init`); later ones reuse it.
 * - Export: issues as JSONL (`bd export`), memories optional.
 * - Import: always a dry run first, which shows what would change; the
 *   real import (`bd import`, upsert) needs a second click.
 * - Health: `bd doctor` on demand. Embedded workspaces only support the
 *   convention checks, which the view says.
 * - Compact (wave «Collier verbindet», package 5): `bd compact --days`
 *   squashes old Dolt history after a preview and a fresh backup; the
 *   closed issues bd could summarize are listed (`bd admin compact
 *   --analyze`), summarizing itself stays in the terminal.
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import {
  open as openDialog,
  save as saveDialog,
} from '@tauri-apps/plugin-dialog'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import type { HealthStatus, ImportOutcome } from '@/lib/bindings'
import { formatBdError } from '@/lib/error-format'
import {
  displayDestination,
  useBackupStatus,
  useBackupSync,
  useCompactCandidates,
  useCompactHistory,
  useCompactPreview,
  useDoctor,
  useExportJsonl,
  useImportJsonl,
} from '@/hooks/useSafety'

const JSONL_FILTER = [{ name: 'JSONL', extensions: ['jsonl'] }]
const COMPACT_DAYS = [30, 90, 180, 365] as const

const STATUS_COLOR: Record<HealthStatus, string> = {
  ok: 'var(--success, #16a34a)',
  warning: 'var(--warning, #d97706)',
  error: 'var(--danger)',
}

function Section({
  id,
  title,
  hint,
  children,
}: {
  id: string
  title: string
  hint: string
  children: React.ReactNode
}) {
  return (
    <section
      data-testid={`safety-${id}`}
      className="flex flex-col gap-2 rounded-[var(--radius)] border border-[color:var(--border)] p-3"
    >
      <h2 className="text-[13px] font-semibold">{title}</h2>
      <p className="text-[12px] text-[color:var(--muted-foreground)]">{hint}</p>
      {children}
    </section>
  )
}

function ErrorLine({ error, id }: { error: unknown; id: string }) {
  if (!error) return null
  return (
    <p
      role="alert"
      data-testid={`safety-${id}-error`}
      className="text-[12px] text-[color:var(--danger)]"
    >
      {formatBdError(error)}
    </p>
  )
}

export function SafetyView({ cwd }: { cwd: string }) {
  return (
    <div
      data-testid="safety-view"
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4"
    >
      <BackupSection cwd={cwd} />
      <ExportSection cwd={cwd} />
      <ImportSection cwd={cwd} />
      <HealthSection cwd={cwd} />
      <CompactSection cwd={cwd} />
    </div>
  )
}

function BackupSection({ cwd }: { cwd: string }) {
  const { t, i18n } = useTranslation()
  const status = useBackupStatus(cwd)
  const sync = useBackupSync(cwd)

  const run = async (pickFolder: boolean) => {
    let destination: string | null = null
    if (pickFolder) {
      const picked = await openDialog({ directory: true, multiple: false })
      if (typeof picked !== 'string') return
      destination = picked
    }
    sync.mutate(destination, {
      onSuccess: () => toast.success(t('beads.views.safety.backup.done')),
    })
  }

  const current = status.data
  const configured = current?.configured === true
  return (
    <Section
      id="backup"
      title={t('beads.views.safety.backup.title')}
      hint={t('beads.views.safety.backup.hint')}
    >
      {current ? (
        <p data-testid="safety-backup-status" className="text-[12px]">
          {configured && current.destination
            ? t('beads.views.safety.backup.target', {
                target: displayDestination(current.destination),
              })
            : t('beads.views.safety.backup.none')}
          {current.lastSync
            ? ` · ${t('beads.views.safety.backup.last', {
                time: new Date(current.lastSync).toLocaleString(i18n.language),
              })}`
            : null}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          data-testid="safety-backup-now"
          disabled={sync.isPending || status.isLoading}
          onClick={() => void run(!configured)}
        >
          {sync.isPending
            ? t('beads.views.safety.backup.running')
            : configured
              ? t('beads.views.safety.backup.now')
              : t('beads.views.safety.backup.first')}
        </Button>
        {configured ? (
          <Button
            size="sm"
            variant="outline"
            data-testid="safety-backup-change"
            disabled={sync.isPending}
            onClick={() => void run(true)}
          >
            {t('beads.views.safety.backup.change')}
          </Button>
        ) : null}
      </div>
      <ErrorLine id="backup" error={status.error ?? sync.error} />
    </Section>
  )
}

function ExportSection({ cwd }: { cwd: string }) {
  const { t } = useTranslation()
  const exporter = useExportJsonl(cwd)
  const [includeMemories, setIncludeMemories] = useState(false)

  const run = async () => {
    const file = await saveDialog({
      defaultPath: 'issues.jsonl',
      filters: JSONL_FILTER,
    })
    if (typeof file !== 'string') return
    exporter.mutate(
      { file, includeMemories },
      {
        onSuccess: count =>
          toast.success(t('beads.views.safety.export.done', { count, file })),
      }
    )
  }

  return (
    <Section
      id="export"
      title={t('beads.views.safety.export.title')}
      hint={t('beads.views.safety.export.hint')}
    >
      <label className="flex items-center gap-2 text-[12px]">
        <input
          type="checkbox"
          data-testid="safety-export-memories"
          checked={includeMemories}
          onChange={e => setIncludeMemories(e.target.checked)}
        />
        {t('beads.views.safety.export.memories')}
      </label>
      <div>
        <Button
          size="sm"
          variant="outline"
          data-testid="safety-export-run"
          disabled={exporter.isPending}
          onClick={() => void run()}
        >
          {t('beads.views.safety.export.run')}
        </Button>
      </div>
      <ErrorLine id="export" error={exporter.error} />
    </Section>
  )
}

function importSummary(t: TFunction, outcome: ImportOutcome): string {
  const issues = t('beads.views.safety.import.summary', {
    created: outcome.created,
    updated: outcome.updated,
    unchanged: outcome.unchanged,
    skipped: outcome.skipped,
  })
  return outcome.memories > 0
    ? `${issues} · ${t('beads.views.safety.import.memories', { count: outcome.memories })}`
    : issues
}

function ImportSection({ cwd }: { cwd: string }) {
  const { t } = useTranslation()
  const importer = useImportJsonl(cwd)
  const [pending, setPending] = useState<{
    file: string
    preview: ImportOutcome
  } | null>(null)

  const pick = async () => {
    const file = await openDialog({
      multiple: false,
      directory: false,
      filters: JSONL_FILTER,
    })
    if (typeof file !== 'string') return
    importer.mutate(
      { file, dryRun: true },
      { onSuccess: preview => setPending({ file, preview }) }
    )
  }

  const confirm = () => {
    if (!pending) return
    importer.mutate(
      { file: pending.file, dryRun: false },
      {
        onSuccess: outcome => {
          setPending(null)
          toast.success(importSummary(t, outcome))
        },
      }
    )
  }

  return (
    <Section
      id="import"
      title={t('beads.views.safety.import.title')}
      hint={t('beads.views.safety.import.hint')}
    >
      {pending ? (
        <div className="flex flex-col gap-2">
          <p data-testid="safety-import-preview" className="text-[12px]">
            {t('beads.views.safety.import.preview', { file: pending.file })}{' '}
            {importSummary(t, pending.preview)}
          </p>
          <div className="flex gap-2">
            <Button
              size="sm"
              data-testid="safety-import-confirm"
              disabled={importer.isPending}
              onClick={confirm}
            >
              {t('beads.views.safety.import.confirm')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              data-testid="safety-import-cancel"
              disabled={importer.isPending}
              onClick={() => setPending(null)}
            >
              {t('beads.common.cancel')}
            </Button>
          </div>
        </div>
      ) : (
        <div>
          <Button
            size="sm"
            variant="outline"
            data-testid="safety-import-pick"
            disabled={importer.isPending}
            onClick={() => void pick()}
          >
            {t('beads.views.safety.import.pick')}
          </Button>
        </div>
      )}
      <ErrorLine id="import" error={importer.error} />
    </Section>
  )
}

function HealthSection({ cwd }: { cwd: string }) {
  const { t } = useTranslation()
  const doctor = useDoctor(cwd)
  const report = doctor.data

  return (
    <Section
      id="health"
      title={t('beads.views.safety.health.title')}
      hint={t('beads.views.safety.health.hint')}
    >
      <div>
        <Button
          size="sm"
          variant="outline"
          data-testid="safety-health-run"
          disabled={doctor.isPending}
          onClick={() => doctor.mutate()}
        >
          {doctor.isPending
            ? t('beads.views.safety.health.running')
            : t('beads.views.safety.health.run')}
        </Button>
      </div>
      {report?.limited ? (
        <p
          data-testid="safety-health-limited"
          className="text-[12px] text-[color:var(--muted-foreground)]"
        >
          {t('beads.views.safety.health.limited')}
        </p>
      ) : null}
      {report && report.checks.length === 0 ? (
        <p data-testid="safety-health-empty" className="text-[12px]">
          {t('beads.views.safety.health.empty')}
        </p>
      ) : null}
      {report && report.checks.length > 0 ? (
        <ul data-testid="safety-health-list" className="flex flex-col gap-1">
          {report.checks.map(check => (
            <li
              key={check.name}
              data-testid={`safety-health-${check.name}`}
              data-status={check.status}
              className="flex flex-wrap items-baseline gap-2 text-[12px]"
            >
              <span
                aria-hidden
                className="inline-block size-2 shrink-0 rounded-full"
                style={{ background: STATUS_COLOR[check.status] }}
              />
              <span className="font-medium">
                {t(`beads.views.safety.health.status.${check.status}`)}
              </span>
              <span>{check.message}</span>
              <span className="font-mono text-[11px] text-[color:var(--muted-foreground)]">
                {check.name}
              </span>
              {check.fix ? (
                <code className="text-[11px]">{check.fix}</code>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <ErrorLine id="health" error={doctor.error} />
    </Section>
  )
}

function CompactSection({ cwd }: { cwd: string }) {
  const { t, i18n } = useTranslation()
  const [days, setDays] = useState<number>(90)
  const [confirming, setConfirming] = useState(false)
  const backup = useBackupStatus(cwd)
  const preview = useCompactPreview(cwd)
  const compact = useCompactHistory(cwd)
  const candidates = useCompactCandidates(cwd)
  const shown = preview.data?.days === days ? preview.data.preview : null
  const configured = backup.data?.configured === true
  const canRun =
    configured && shown !== null && shown.oldCommits > 0 && !compact.isPending

  const run = () => {
    if (!confirming) {
      setConfirming(true)
      return
    }
    setConfirming(false)
    compact.mutate(days, {
      onSuccess: outcome => {
        preview.reset()
        toast.success(
          t('beads.views.safety.compact.done', {
            before: outcome.commitsBefore,
            after: outcome.commitsAfter,
            mb: ((outcome.freedBytes ?? 0) / 1_048_576).toLocaleString(
              i18n.language,
              {
                maximumFractionDigits: 1,
              }
            ),
          })
        )
      },
    })
  }

  return (
    <Section
      id="compact"
      title={t('beads.views.safety.compact.title')}
      hint={t('beads.views.safety.compact.hint')}
    >
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-[12px]">
          {t('beads.views.safety.compact.keep')}
          <select
            data-testid="safety-compact-days"
            className="h-7 rounded-[var(--radius)] border border-[color:var(--border)] bg-transparent px-2 text-[12px]"
            value={days}
            onChange={e => {
              setDays(Number(e.target.value))
              setConfirming(false)
            }}
          >
            {COMPACT_DAYS.map(n => (
              <option key={n} value={n}>
                {t('beads.views.safety.compact.days', { count: n })}
              </option>
            ))}
          </select>
        </label>
        <Button
          size="sm"
          variant="outline"
          data-testid="safety-compact-preview"
          disabled={preview.isPending || compact.isPending}
          onClick={() => preview.mutate(days)}
        >
          {t('beads.views.safety.compact.preview')}
        </Button>
        <Button
          size="sm"
          variant={confirming ? 'destructive' : 'default'}
          data-testid="safety-compact-run"
          disabled={!canRun}
          onClick={run}
        >
          {compact.isPending
            ? t('beads.views.safety.compact.running')
            : confirming
              ? t('beads.views.safety.compact.confirm')
              : t('beads.views.safety.compact.run')}
        </Button>
      </div>
      {shown ? (
        <p data-testid="safety-compact-plan" className="text-[12px]">
          {shown.oldCommits === 0
            ? t('beads.views.safety.compact.nothing', {
                date: shown.cutoffDate,
              })
            : t('beads.views.safety.compact.plan', {
                old: shown.oldCommits,
                total: shown.totalCommits,
                recent: shown.recentCommits,
                date: shown.cutoffDate,
              })}
        </p>
      ) : null}
      {backup.data && !configured ? (
        <p
          data-testid="safety-compact-needs-backup"
          className="text-[12px] text-[color:var(--muted-foreground)]"
        >
          {t('beads.views.safety.compact.needsBackup')}
        </p>
      ) : null}
      <ErrorLine id="compact" error={preview.error ?? compact.error} />

      <h3 className="mt-2 text-[12px] font-semibold">
        {t('beads.views.safety.compact.candidates.title')}
      </h3>
      <p className="text-[12px] text-[color:var(--muted-foreground)]">
        {t('beads.views.safety.compact.candidates.hint')}
      </p>
      {candidates.data && candidates.data.length === 0 ? (
        <p
          data-testid="safety-compact-candidates-empty"
          className="text-[12px]"
        >
          {t('beads.views.safety.compact.candidates.empty')}
        </p>
      ) : null}
      {candidates.data && candidates.data.length > 0 ? (
        <ul
          data-testid="safety-compact-candidates"
          className="flex flex-col gap-1 text-[12px]"
        >
          {candidates.data.map(c => (
            <li key={c.id} className="flex flex-wrap items-baseline gap-2">
              <span className="font-mono text-[11px] text-[color:var(--muted-foreground)]">
                {c.id}
              </span>
              <span>{c.title}</span>
              <span className="text-[color:var(--muted-foreground)]">
                {t('beads.views.safety.compact.candidates.age', {
                  count: c.ageDays,
                })}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <ErrorLine id="compact-candidates" error={candidates.error} />
    </Section>
  )
}
