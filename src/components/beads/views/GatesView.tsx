/**
 * GatesView — read-only list of async workflow gates.
 *
 * M6 R-Gates-UI: surface `bd gate list` in the GUI so the operator
 * can see what's blocking their workflow without dropping to the
 * CLI. Gates are issues with `issue_type == "gate"` (see
 * `IssueType::Gate` in src-tauri/src/beads/types.rs) and the Rust
 * `bd_gate_list` command wraps `bd gate list [--all] --json`,
 * returning one `GateEntry { issue, is_closed }` per row.
 *
 * Write actions (`bd gate resolve`, `bd gate create`) are out of
 * scope for this card — the M6 goal is to *make gates visible* so
 * the operator can answer "what is blocking my workflow right
 * now" without leaving the GUI. Resolving a gate remains a CLI
 * action until a follow-up card lands the write path.
 *
 * Default scope: open gates only (`includeClosed: false`). The
 * "Show closed" toggle expands to the full history view, matching
 * the CLI's own default scope semantics. The toggle is a UI-only
 * mutation (the query key embeds `includeClosed` so the cache
 * stays correct across toggles).
 *
 * The view reuses the canonical Issue shape from the bindings —
 * each row renders the gate's title, status pill, priority dot,
 * and age. Clicking the row opens the gate's detail drawer via
 * `onOpenIssue(id)` so the operator can read the full
 * description + the issues it blocks. Per M5 keyboard nav, the
 * row buttons are focusable; the view itself does not need its
 * own keyboard layer (the global j/k layer lives on
 * IssueListView, not here — gates are a low-frequency browse).
 *
 * State onion: server state lives in TanStack Query
 * (`['beads', 'gates', cwd, includeClosed]` keyspace); UI state
 * (loading, error, empty, list) is derived in the component.
 */
import { useState, type FormEvent } from 'react'
import type { CSSProperties } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import { Hourglass } from 'lucide-react'
import { commands } from '@/lib/tauri-bindings'
import type { GateEntry, Issue } from '@/lib/bindings'
import { palette, radius, space, type } from '@/lib/design-tokens'
import { formatError } from '@/lib/error-format'
import {
  actionButtonStyle,
  buttonDisabledStyle,
  inputStyle,
  viewContainerStyle,
} from '@/lib/form-styles'
import { EmptyState } from '@/components/atoms'
import { StatusPill } from '@/components/beads/issues/badges/StatusPill'
import { PriorityDot } from '@/components/beads/issues/badges/PriorityDot'

export interface GatesViewProps {
  /** Repository root passed to `bd gate list`. */
  cwd: string
  /** Called when a row is activated. */
  onOpenIssue: (id: string) => void
}

const toolbarStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  padding: `${space[2]}px ${space[4]}px`,
  borderBottom: `1px solid ${palette.borderStrong}`,
  backgroundColor: palette.surface,
  fontFamily: type.fontFamily.mono,
  fontSize: type.fontSize.xs,
  color: palette.textMuted,
}

const toggleStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: space[2],
  background: 'transparent',
  border: `1px solid ${palette.borderStrong}`,
  borderRadius: radius.sm,
  padding: `${space[1]}px ${space[2]}px`,
  color: palette.textMuted,
  cursor: 'pointer',
  fontFamily: 'inherit',
  fontSize: 'inherit',
}

const toggleStyleActive: CSSProperties = {
  ...toggleStyle,
  borderColor: palette.accent,
  color: palette.accentText,
}

const listStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  flex: 1,
  minHeight: 0,
  overflowY: 'auto',
}

const rowStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'auto 1fr auto auto',
  alignItems: 'center',
  gap: space[3],
  padding: `${space[2]}px ${space[4]}px`,
  background: 'transparent',
  border: 'none',
  textAlign: 'start',
  cursor: 'pointer',
  flex: 1,
  minWidth: 0,
  color: palette.textPrimary,
  fontFamily: 'inherit',
}

const rowWrapperStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  borderBottom: `1px solid ${palette.borderStrong}`,
}

const rowLineStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: space[2],
  paddingInlineEnd: space[4],
}

const resolveButtonStyle: CSSProperties = {
  ...toggleStyle,
  flexShrink: 0,
}

const resolveFormStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: space[2],
  padding: `0 ${space[4]}px ${space[2]}px`,
}

const rowTitleStyle: CSSProperties = {
  fontSize: type.fontSize.sm,
  fontWeight: type.fontWeight.medium,
}

const rowMetaStyle: CSSProperties = {
  fontSize: type.fontSize.xs,
  color: palette.textMuted,
  fontFamily: type.fontFamily.mono,
}

const rowClosedStyle: CSSProperties = {
  ...rowStyle,
  opacity: 0.55,
}

const errorStyle: CSSProperties = {
  fontSize: type.fontSize.sm,
  color: palette.danger,
  padding: space[4],
}

const loadingRowStyle: CSSProperties = {
  height: 36,
  backgroundColor: palette.surfaceHigh,
  opacity: 0.5,
  margin: space[2],
  borderRadius: radius.sm,
}

/** Format an ISO timestamp as a short relative "5m ago" / "2d ago"
 * label. The bd wire format is RFC 3339; we parse it with `Date`
 * (no chrono on the TS side) so the render works in any timezone
 * the user happens to be in. */
function relativeAge(iso: string): string {
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return iso
  const diffMs = Date.now() - t
  if (diffMs < 60_000) return 'just now'
  if (diffMs < 3_600_000) return `${Math.round(diffMs / 60_000)}m ago`
  if (diffMs < 86_400_000) return `${Math.round(diffMs / 3_600_000)}h ago`
  return `${Math.round(diffMs / 86_400_000)}d ago`
}

/**
 * Render one row of the gates list. Stateless — the parent owns
 * the data and the click handler. The `issue` shape is the same
 * `Issue` struct the rest of the app reads; we render the title,
 * status pill, priority dot, and an "x min ago" age label.
 */
function GateRow({
  cwd,
  entry,
  onActivate,
}: {
  cwd: string
  entry: GateEntry
  onActivate: () => void
}) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [resolving, setResolving] = useState(false)
  const [reason, setReason] = useState('')
  const issue: Issue = entry.issue
  const isClosed = entry.isClosed
  const style = isClosed ? rowClosedStyle : rowStyle

  // Collier-nk0: resolve (close) a gate by hand. Afterwards the gate
  // list and every issue query refetch, so the blocked issue moves
  // to "ready" on its own.
  const resolveMutation = useMutation({
    mutationFn: async (r: string) => {
      const trimmed = r.trim()
      const result = await commands.bdGateResolve(
        cwd,
        issue.id,
        trimmed.length > 0 ? trimmed : null
      )
      if (result.status === 'ok') return result.data
      throw result.error
    },
    onSuccess: () => {
      setResolving(false)
      setReason('')
      void queryClient.invalidateQueries({ queryKey: ['beads'] })
      toast.success(t('beads.views.gates.resolved', { id: issue.id }))
    },
  })

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault()
    if (resolveMutation.isPending) return
    resolveMutation.mutate(reason)
  }

  return (
    <div style={rowWrapperStyle}>
      <div style={rowLineStyle}>
        <button
          type="button"
          role="listitem"
          data-testid="gate-row"
          data-gate-id={issue.id}
          data-gate-status={issue.status}
          data-gate-closed={isClosed ? 'true' : 'false'}
          aria-label={issue.title}
          onClick={onActivate}
          style={style}
        >
          <StatusPill status={issue.status} />
          <span style={rowTitleStyle}>
            {issue.title}
            <span style={rowMetaStyle}> · {issue.id}</span>
          </span>
          <PriorityDot priority={issue.priority} />
          <span style={rowMetaStyle}>{relativeAge(issue.created_at)}</span>
        </button>
        {!isClosed && !resolving ? (
          <button
            type="button"
            data-testid="gate-resolve"
            data-gate-id={issue.id}
            aria-label={t('beads.views.gates.resolveAria', { id: issue.id })}
            onClick={() => {
              resolveMutation.reset()
              setResolving(true)
            }}
            style={resolveButtonStyle}
          >
            {t('beads.views.gates.resolve')}
          </button>
        ) : null}
      </div>
      {resolving ? (
        <form
          data-testid="gate-resolve-form"
          onSubmit={handleSubmit}
          style={resolveFormStyle}
        >
          <input
            type="text"
            data-testid="gate-resolve-reason"
            value={reason}
            onChange={e => setReason(e.target.value)}
            placeholder={t('beads.views.gates.reasonPlaceholder')}
            aria-label={t('beads.views.gates.reason')}
            disabled={resolveMutation.isPending}
            style={{ ...inputStyle, flex: 1 }}
            autoFocus
          />
          <button
            type="button"
            data-testid="gate-resolve-cancel"
            onClick={() => {
              setResolving(false)
              setReason('')
            }}
            disabled={resolveMutation.isPending}
            style={actionButtonStyle}
          >
            {t('beads.common.cancel')}
          </button>
          <button
            type="submit"
            data-testid="gate-resolve-confirm"
            disabled={resolveMutation.isPending}
            style={
              resolveMutation.isPending
                ? buttonDisabledStyle
                : actionButtonStyle
            }
          >
            {resolveMutation.isPending
              ? t('beads.views.gates.resolving')
              : t('beads.views.gates.confirmResolve')}
          </button>
        </form>
      ) : null}
      {resolveMutation.isError ? (
        <div data-testid="gate-resolve-error" role="alert" style={errorStyle}>
          {formatError(resolveMutation.error)}
        </div>
      ) : null}
    </div>
  )
}

export function GatesView({ cwd, onOpenIssue }: GatesViewProps) {
  const { t } = useTranslation()
  // Toggle is local UI state — flipping it refetches the same
  // command with `includeClosed: true` (the Rust command reads
  // the `include_closed` arg and passes `--all` to `bd gate list`).
  const [includeClosed, setIncludeClosed] = useState(false)

  const { data, isLoading, error } = useQuery({
    queryKey: ['beads', 'gates', cwd, includeClosed],
    queryFn: async () => {
      const result = await commands.bdGateList(cwd, includeClosed)
      if (result.status === 'ok') return result.data
      throw result.error
    },
  })

  if (isLoading) {
    return (
      <section
        data-testid="gates-view"
        style={viewContainerStyle}
        aria-busy="true"
      >
        <div data-testid="gates-loading" style={listStyle}>
          {[0, 1, 2].map(i => (
            <div key={i} data-testid="gates-skeleton" style={loadingRowStyle} />
          ))}
        </div>
      </section>
    )
  }

  if (error) {
    return (
      <section data-testid="gates-view" style={viewContainerStyle}>
        <div data-testid="gates-error" style={errorStyle} role="alert">
          {formatError(error)}
        </div>
      </section>
    )
  }

  const entries = data ?? []
  const openCount = entries.filter(e => !e.isClosed).length

  return (
    <section
      data-testid="gates-view"
      style={viewContainerStyle}
      aria-label={t('beads.views.gates.title')}
    >
      <div data-testid="gates-toolbar" style={toolbarStyle}>
        <span>
          {includeClosed
            ? t('beads.views.gates.total', { count: entries.length })
            : t('beads.views.gates.openCount', { count: openCount })}
        </span>
        <button
          type="button"
          data-testid="gates-toggle-include-closed"
          data-active={includeClosed ? 'true' : 'false'}
          onClick={() => setIncludeClosed(v => !v)}
          style={includeClosed ? toggleStyleActive : toggleStyle}
        >
          {t('beads.views.gates.includeClosed')}
        </button>
      </div>
      {entries.length === 0 ? (
        <div
          data-testid="gates-empty"
          className="flex flex-1 items-center justify-center"
        >
          <EmptyState
            icon={Hourglass}
            title={t('beads.views.gates.empty.title')}
            body={t('beads.views.gates.empty.body')}
          />
        </div>
      ) : (
        <ul data-testid="gates-list" role="list" style={listStyle}>
          {entries.map(entry => (
            <li key={entry.issue.id} style={{ listStyle: 'none' }}>
              <GateRow
                cwd={cwd}
                entry={entry}
                onActivate={() => onOpenIssue(entry.issue.id)}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
