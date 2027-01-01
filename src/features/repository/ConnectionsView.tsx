/**
 * ConnectionsView — «Connections» (wave «Collier verbindet», package 1).
 *
 * Links the workspace to a GitHub repository and syncs issues with
 * `bd github sync`:
 * - Status: repository and where the token comes from (environment,
 *   GitHub CLI, bd's user config). Collier never stores a token.
 * - Sync: direction, conflict rule and optional issue ids. A sync can
 *   overwrite local edits, so the view always runs a preview
 *   (`--dry-run`) first; «Sync now» is enabled only for the settings
 *   that preview ran with.
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import type {
  GithubConflict,
  GithubDirection,
  GithubStatus,
  GithubSyncOutcome,
  PlannedAction,
  SyncCounts,
  TokenSource,
} from '@/lib/bindings'
import { formatBdError } from '@/lib/error-format'
import { BeadsServices } from './BeadsServices'
import { OtherRepositories } from './OtherRepositories'
import { useProvenanceByRef, shortRef } from '@/hooks/useProvenance'
import {
  parseIssueIds,
  useGithubSetRepository,
  useGithubStatus,
  useGithubSync,
} from '@/hooks/useGithub'

const DIRECTIONS: readonly GithubDirection[] = [
  'both',
  'pull_only',
  'push_only',
]
const CONFLICTS: readonly GithubConflict[] = ['newer', 'local', 'github']

const TOKEN_KEYS: Record<TokenSource, string> = {
  environment: 'beads.views.connections.token.environment',
  github_cli: 'beads.views.connections.token.githubCli',
  bd_config: 'beads.views.connections.token.bdConfig',
  missing: 'beads.views.connections.token.missing',
}

const ACTION_KEYS: Record<PlannedAction, string> = {
  create_on_github: 'beads.views.connections.plan.createOnGithub',
  update_on_github: 'beads.views.connections.plan.updateOnGithub',
  create_local: 'beads.views.connections.plan.createLocal',
  update_local: 'beads.views.connections.plan.updateLocal',
  other: 'beads.views.connections.plan.other',
}

const selectClass =
  'h-7 rounded-[var(--radius)] border border-[color:var(--border)] bg-transparent px-2 text-[12px]'
const inputClass =
  'h-7 min-w-0 flex-1 rounded-[var(--radius)] border border-[color:var(--border)] bg-transparent px-2 text-[12px]'

function ErrorLine({ error, id }: { error: unknown; id: string }) {
  if (!error) return null
  return (
    <p
      role="alert"
      data-testid={`connections-${id}-error`}
      className="text-[12px] text-[color:var(--danger)]"
    >
      {formatBdError(error)}
    </p>
  )
}

export function ConnectionsView({
  cwd,
  onOpenIssue,
}: {
  cwd: string
  onOpenIssue: (id: string) => void
}) {
  const { t } = useTranslation()
  const status = useGithubStatus(cwd)
  return (
    <div
      data-testid="connections-view"
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4"
    >
      <section
        data-testid="connections-github"
        className="flex flex-col gap-3 rounded-[var(--radius)] border border-[color:var(--border)] p-3"
      >
        <h2 className="text-[13px] font-semibold">
          {t('beads.views.connections.github.title')}
        </h2>
        <p className="text-[12px] text-[color:var(--muted-foreground)]">
          {t('beads.views.connections.github.hint')}
        </p>
        <ErrorLine error={status.error} id="status" />
        {status.data ? (
          <>
            <RepositoryForm
              key={status.data.repository ?? ''}
              cwd={cwd}
              status={status.data}
            />
            <TokenLine source={status.data.tokenSource} />
            {status.data.ready ? (
              // Keyed by repository: a preview made for another
              // repository must not unlock «Sync now» (Codex, #351).
              <SyncPanel key={status.data.repository ?? ''} cwd={cwd} />
            ) : null}
          </>
        ) : null}
      </section>
      <BeadsServices cwd={cwd} />
      <OtherRepositories cwd={cwd} />
      <OriginLookup cwd={cwd} onOpenIssue={onOpenIssue} />
    </div>
  )
}

/** «Which issue is this commit or PR about?» (`bd provenance by-ref`). */
function OriginLookup({
  cwd,
  onOpenIssue,
}: {
  cwd: string
  onOpenIssue: (id: string) => void
}) {
  const { t } = useTranslation()
  const [reference, setReference] = useState('')
  const lookup = useProvenanceByRef(cwd)
  return (
    <section
      data-testid="connections-origin"
      className="flex flex-col gap-2 rounded-[var(--radius)] border border-[color:var(--border)] p-3"
    >
      <h2 className="text-[13px] font-semibold">
        {t('beads.views.connections.origin.title')}
      </h2>
      <p className="text-[12px] text-[color:var(--muted-foreground)]">
        {t('beads.views.connections.origin.hint')}
      </p>
      <form
        className="flex gap-2"
        onSubmit={event => {
          event.preventDefault()
          if (reference.trim()) lookup.mutate(reference)
        }}
      >
        <input
          aria-label={t('beads.views.connections.origin.title')}
          data-testid="connections-origin-ref"
          className={inputClass}
          placeholder={t('beads.provenance.refPlaceholder')}
          value={reference}
          onChange={event => setReference(event.target.value)}
        />
        <Button
          size="sm"
          type="submit"
          data-testid="connections-origin-find"
          disabled={!reference.trim() || lookup.isPending}
        >
          {t('beads.views.connections.origin.find')}
        </Button>
      </form>
      <ErrorLine error={lookup.error} id="origin" />
      {lookup.data && lookup.data.length === 0 ? (
        <p data-testid="connections-origin-none" className="text-[12px]">
          {t('beads.views.connections.origin.none')}
        </p>
      ) : null}
      {lookup.data && lookup.data.length > 0 ? (
        <ul
          data-testid="connections-origin-list"
          className="flex flex-col gap-1"
        >
          {lookup.data.map(event => (
            <li key={event.id} className="flex gap-2 text-[12px]">
              <button
                type="button"
                className="font-mono underline"
                data-testid="connections-origin-issue"
                onClick={() => onOpenIssue(event.issueId)}
              >
                {event.issueId}
              </button>
              <span>
                {t(`beads.provenance.kind.${event.kind}`, {
                  defaultValue: event.kind,
                })}
              </span>
              {event.reference ? (
                <code>{shortRef(event.reference, event.refKind)}</code>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  )
}

function RepositoryForm({
  cwd,
  status,
}: {
  cwd: string
  status: GithubStatus
}) {
  const { t } = useTranslation()
  const [value, setValue] = useState(status.repository ?? '')
  const save = useGithubSetRepository(cwd)
  const changed = value.trim() !== (status.repository ?? '')
  return (
    <form
      className="flex flex-col gap-1"
      onSubmit={event => {
        event.preventDefault()
        if (!changed) return
        save.mutate(value, {
          onSuccess: () =>
            toast.success(t('beads.views.connections.repository.saved')),
        })
      }}
    >
      <label
        htmlFor="connections-repository"
        className="text-[12px] font-medium"
      >
        {t('beads.views.connections.repository.label')}
      </label>
      <div className="flex gap-2">
        <input
          id="connections-repository"
          data-testid="connections-repository"
          className={inputClass}
          placeholder="owner/repo"
          value={value}
          onChange={event => setValue(event.target.value)}
        />
        <Button
          size="sm"
          type="submit"
          data-testid="connections-repository-save"
          disabled={!changed || save.isPending}
        >
          {t('beads.views.connections.repository.save')}
        </Button>
      </div>
      <ErrorLine error={save.error} id="repository" />
    </form>
  )
}

function TokenLine({ source }: { source: TokenSource }) {
  const { t } = useTranslation()
  return (
    <p
      data-testid="connections-token"
      data-source={source}
      className={
        source === 'missing'
          ? 'text-[12px] text-[color:var(--danger)]'
          : 'text-[12px]'
      }
    >
      {t(TOKEN_KEYS[source])}
    </p>
  )
}

interface SyncSettings {
  direction: GithubDirection
  conflict: GithubConflict
  issues: string
}

const sameSettings = (a: SyncSettings, b: SyncSettings) =>
  a.direction === b.direction &&
  a.conflict === b.conflict &&
  parseIssueIds(a.issues).join(',') === parseIssueIds(b.issues).join(',')

function SyncPanel({ cwd }: { cwd: string }) {
  const { t } = useTranslation()
  const [settings, setSettings] = useState<SyncSettings>({
    direction: 'both',
    conflict: 'newer',
    issues: '',
  })
  const [previewed, setPreviewed] = useState<SyncSettings | null>(null)
  const sync = useGithubSync(cwd)
  const run = (dryRun: boolean) => {
    const ran = settings
    sync.mutate(
      {
        direction: ran.direction,
        conflict: ran.conflict,
        dryRun,
        issues: parseIssueIds(ran.issues),
      },
      {
        onSuccess: outcome => {
          if (dryRun) {
            setPreviewed(ran)
            return
          }
          setPreviewed(null)
          toast.success(t('beads.views.connections.sync.done'))
          if (outcome.warnings.length > 0)
            toast.warning(outcome.warnings.join('\n'))
        },
      }
    )
  }
  const canSync =
    previewed !== null && sameSettings(previewed, settings) && !sync.isPending
  const update = (patch: Partial<SyncSettings>) =>
    setSettings(current => ({ ...current, ...patch }))

  return (
    <div data-testid="connections-sync" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 text-[12px]">
        <label htmlFor="connections-direction">
          {t('beads.views.connections.sync.direction')}
        </label>
        <select
          id="connections-direction"
          data-testid="connections-direction"
          className={selectClass}
          value={settings.direction}
          onChange={event =>
            update({ direction: event.target.value as GithubDirection })
          }
        >
          {DIRECTIONS.map(direction => (
            <option key={direction} value={direction}>
              {t(`beads.views.connections.direction.${direction}`)}
            </option>
          ))}
        </select>
        <label htmlFor="connections-conflict">
          {t('beads.views.connections.sync.conflict')}
        </label>
        <select
          id="connections-conflict"
          data-testid="connections-conflict"
          className={selectClass}
          value={settings.conflict}
          onChange={event =>
            update({ conflict: event.target.value as GithubConflict })
          }
        >
          {CONFLICTS.map(conflict => (
            <option key={conflict} value={conflict}>
              {t(`beads.views.connections.conflict.${conflict}`)}
            </option>
          ))}
        </select>
      </div>
      <div className="flex items-center gap-2 text-[12px]">
        <label htmlFor="connections-issues">
          {t('beads.views.connections.sync.issues')}
        </label>
        <input
          id="connections-issues"
          data-testid="connections-issues"
          className={inputClass}
          placeholder={t('beads.views.connections.sync.issuesPlaceholder')}
          value={settings.issues}
          onChange={event => update({ issues: event.target.value })}
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          data-testid="connections-preview"
          disabled={sync.isPending}
          onClick={() => run(true)}
        >
          {t('beads.views.connections.sync.preview')}
        </Button>
        <Button
          size="sm"
          data-testid="connections-run"
          disabled={!canSync}
          onClick={() => run(false)}
        >
          {sync.isPending
            ? t('beads.views.connections.sync.running')
            : t('beads.views.connections.sync.run')}
        </Button>
      </div>
      <p className="text-[12px] text-[color:var(--muted-foreground)]">
        {t('beads.views.connections.sync.previewFirst')}
      </p>
      <ErrorLine error={sync.error} id="sync" />
      {sync.data ? <Outcome outcome={sync.data} /> : null}
    </div>
  )
}

function countsText(t: TFunction, key: string, counts: SyncCounts) {
  const base = t(key, { count: counts.total })
  if (counts.created === null || counts.updated === null) return base
  return `${base} ${t('beads.views.connections.result.split', {
    created: counts.created,
    updated: counts.updated,
  })}`
}

function Outcome({ outcome }: { outcome: GithubSyncOutcome }) {
  const { t } = useTranslation()
  if (outcome.dryRun) {
    if (outcome.planned.length === 0) {
      return (
        <p data-testid="connections-plan-empty" className="text-[12px]">
          {t('beads.views.connections.plan.empty')}
        </p>
      )
    }
    return (
      <ul data-testid="connections-plan" className="flex flex-col gap-1">
        {outcome.planned.map((change, index) => (
          <li
            key={`${change.action}-${index}`}
            data-action={change.action}
            className="text-[12px]"
          >
            <span className="font-medium">{t(ACTION_KEYS[change.action])}</span>{' '}
            {change.title}
          </li>
        ))}
      </ul>
    )
  }
  return (
    <div data-testid="connections-result" className="text-[12px]">
      {outcome.pulled ? (
        <p>
          {countsText(
            t,
            'beads.views.connections.result.pulled',
            outcome.pulled
          )}
        </p>
      ) : null}
      {outcome.pushed ? (
        <p>
          {countsText(
            t,
            'beads.views.connections.result.pushed',
            outcome.pushed
          )}
        </p>
      ) : null}
      {!outcome.pulled && !outcome.pushed ? (
        <p>{t('beads.views.connections.result.nothing')}</p>
      ) : null}
    </div>
  )
}
