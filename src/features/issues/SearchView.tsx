/**
 * SearchView — single-input search over the Beads workspace.
 *
 * ponytail: state-onion splits the surface cleanly.
 *   - server data → TanStack Query, key `['beads', 'search', cwd, q, mode]`
 *   - UI state (input text, recent searches panel) → `useState`
 *   - persistent recent searches → `localStorage` (no Zustand store needed for v1)
 *
 * Operator detection routes the query to either `bd search` (plain text)
 * or `bd query` (when the input contains `priority:`, `state=`, `>`, `<`, etc.).
 * `hasQueryOperator` is exported so the test file can verify the routing
 * directly without driving the form.
 *
 * Hard-edged Bauhaus: mono only, brand colour reserved for destructive + P0
 * per AC-14, no radius, no animation, hardcoded English. Refactor to
 * wrap a future `IssueListView` (T15) when it lands; the current row
 * pattern mirrors `ReadyView` for visual consistency.
 */
import { useState, type CSSProperties } from 'react'
import { useEffect, useRef } from 'react'
import { useInactiveHalf } from '@/lib/split-half'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Search } from 'lucide-react'
import { commands, type IssueRow } from '@/lib/tauri-bindings'
import { palette, space, type } from '@/lib/design-tokens'
import { buttonStyle } from '@/lib/form-styles'
import { useWorkspaceStore } from '@/store/workspace-store'
import { formatError } from '@/lib/error-format'
import { EmptyState } from '@/components/atoms'
import { StatusPill } from './badges/StatusPill'
import { PriorityDot } from './badges/PriorityDot'
import { TypeIcon } from './badges/TypeIcon'
import { DependencyBadge } from './badges/DependencyBadge'
import { IssueSummarySkeleton } from './IssueSummarySkeleton'
import { KeyboardNavRow } from './KeyboardNavRow'
import { titleStyle, idStyle } from './issue-summary-styles'
import { hasQueryOperator } from './search-syntax'

const RECENT_KEY = 'collier-recent-searches'
const RECENT_MAX = 5

function pushRecent(items: string[], q: string): string[] {
  const trimmed = q.trim()
  if (trimmed.length === 0) return items
  const filtered = items.filter(x => x !== trimmed)
  return [trimmed, ...filtered].slice(0, RECENT_MAX)
}

function readRecent(): string[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage.getItem(RECENT_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((x): x is string => typeof x === 'string')
      .slice(0, RECENT_MAX)
  } catch {
    return []
  }
}

function writeRecent(items: string[]): void {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(RECENT_KEY, JSON.stringify(items))
}

const searchInputClass =
  'w-full h-9 px-3 rounded-[var(--radius)] bg-[color:var(--secondary)] border border-[color:var(--border)] text-[color:var(--foreground)] placeholder:text-[color:var(--muted-foreground)] focus:outline-none focus:ring-2 focus:ring-[color:var(--ring)] focus:ring-offset-2 focus:ring-offset-[color:var(--background)] text-[13px]'

const containerStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: space[3],
  padding: space[4],
  color: palette.textPrimary,
  fontFamily: type.fontFamily.sans,
}

const formStyle: CSSProperties = {
  display: 'flex',
  gap: space[2],
  alignItems: 'center',
}

const recentToggleStyle: CSSProperties = {
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.xs,
  fontWeight: type.fontWeight.medium,
  color: palette.textMuted,
  backgroundColor: 'transparent',
  borderWidth: 0,
  paddingInline: 0,
  paddingBlock: 0,
  cursor: 'pointer',
  alignSelf: 'flex-start',
}

const recentPanelStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: space[1],
  backgroundColor: palette.bg,
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: palette.border,
  padding: space[2],
}

const recentItemStyle: CSSProperties = {
  fontFamily: 'ui-monospace, SFMono-Regular, monospace',
  fontSize: type.fontSize.xs,
  color: palette.textPrimary,
  backgroundColor: 'transparent',
  borderWidth: 0,
  paddingInline: 0,
  paddingBlock: 0,
  textAlign: 'start',
  cursor: 'pointer',
}

const headingStyle: CSSProperties = {
  fontSize: type.fontSize.xl,
  fontWeight: type.fontWeight.bold,
  lineHeight: type.lineHeight.tight,
  margin: 0,
}

const errorStyle: CSSProperties = {
  fontSize: type.fontSize.sm,
  color: palette.textPrimary,
  padding: space[4],
  backgroundColor: palette.bg,
  borderTop: `1px solid ${palette.border}`,
}

export interface SearchViewProps {
  /** Repository root. Hardcoded to '/fake' in the bootstrap pattern. */
  cwd: string
  /** Fires when the user clicks a result row. */
  onOpenIssue?: (id: string) => void
}

export function SearchView({ cwd, onOpenIssue }: SearchViewProps) {
  const { t } = useTranslation()
  const [input, setInput] = useState('')
  const [submittedQuery, setSubmittedQuery] = useState('')
  const [recent, setRecent] = useState<string[]>(() => readRecent())
  const [showRecent, setShowRecent] = useState(false)
  // M5 keyboard navigation: the input gets focus when the user
  // hits `/` (or runs the "Go to search" command from the palette).
  // We listen for the global focus event dispatched by
  // `use-keyboard-navigation` rather than reading a store, so the
  // view stays decoupled from the hook's internals.
  const inputRef = useRef<HTMLInputElement>(null)
  // In the inactive half of a split view (Tempo-01 package 7b) focus
  // would activate that half: `/` and the mount belong to the active
  // half's search alone.
  const inactive = useInactiveHalf() !== null
  const inactiveRef = useRef(inactive)
  useEffect(() => {
    inactiveRef.current = inactive
  }, [inactive])
  useEffect(() => {
    if (inactiveRef.current) return
    // Auto-focus on mount. The keyboard hook dispatches
    // `collier:focus-search-input` synchronously after
    // `setActiveView('search')` — but that event fires before
    // this component has rendered and registered its listener,
    // so the dispatch is lost on the first `/`. Focusing on
    // mount closes that race and matches the user expectation:
    // pressing `/` always lands focus on the search input.
    inputRef.current?.focus()
  }, [])
  useEffect(() => {
    const handler = (): void => {
      if (!inactiveRef.current) inputRef.current?.focus()
    }
    window.addEventListener('collier:focus-search-input', handler)
    return () => {
      window.removeEventListener('collier:focus-search-input', handler)
    }
  }, [])
  const selectedRowId = useWorkspaceStore(s => s.selectedRowId)

  const { data, isLoading, error } = useQuery({
    queryKey: [
      'beads',
      'search',
      cwd,
      submittedQuery,
      hasQueryOperator(submittedQuery) ? 'query' : 'search',
    ],
    queryFn: async () => {
      const router = hasQueryOperator(submittedQuery)
        ? commands.bdQuery
        : commands.bdSearch
      const result = await router(cwd, submittedQuery)
      if (result.status === 'ok') return result.data
      throw result.error
    },
    enabled: submittedQuery.length > 0,
  })

  const issues = data ?? []

  const handleSubmit = (e?: React.FormEvent) => {
    e?.preventDefault()
    const q = input.trim()
    if (q.length === 0) return
    setSubmittedQuery(q)
    const next = pushRecent(recent, q)
    setRecent(next)
    writeRecent(next)
  }

  const handleRecentClick = (q: string) => {
    setInput(q)
    setSubmittedQuery(q)
  }

  return (
    <section data-testid="search-view" style={containerStyle}>
      <h2 style={headingStyle}>
        {t('beads.views.search.title')}{' '}
        {hasQueryOperator(submittedQuery) && submittedQuery
          ? t('beads.search.headingQuery', { query: submittedQuery })
          : submittedQuery
            ? t('beads.search.headingSearch', { query: submittedQuery })
            : ''}
      </h2>

      <form onSubmit={handleSubmit} style={formStyle} role="search">
        <input
          ref={inputRef}
          type="search"
          data-testid="search-input"
          placeholder={t('beads.search.placeholder')}
          value={input}
          onChange={e => setInput(e.target.value)}
          className={searchInputClass}
          aria-label={t('beads.search.inputLabel')}
        />
        <button
          type="submit"
          data-testid="search-submit-button"
          style={buttonStyle}
        >
          {t('beads.search.submit')}
        </button>
      </form>

      {recent.length > 0 ? (
        <button
          data-testid="recent-toggle"
          style={recentToggleStyle}
          onClick={() => setShowRecent((s: boolean) => !s)}
        >
          {showRecent
            ? t('beads.search.hideRecent')
            : t('beads.search.showRecent', { count: recent.length })}
        </button>
      ) : null}
      {showRecent && recent.length > 0 && (
        <div data-testid="recent-searches" style={recentPanelStyle}>
          {recent.map(q => (
            <button
              key={q}
              type="button"
              data-testid="recent-search-item"
              data-query={q}
              onClick={() => handleRecentClick(q)}
              style={recentItemStyle}
            >
              {q}
            </button>
          ))}
        </div>
      )}

      <div data-testid="search-results">
        {submittedQuery.length === 0 ? (
          <div data-testid="search-prompt">
            <EmptyState
              icon={Search}
              title={t('beads.search.prompt.title')}
              body={t('beads.search.prompt.body')}
            />
          </div>
        ) : isLoading ? (
          <IssueSummarySkeleton testidPrefix="search" />
        ) : error ? (
          <div data-testid="search-error" style={errorStyle} role="alert">
            {t('beads.search.failed', { error: formatError(error, '') })}
          </div>
        ) : issues.length === 0 ? (
          <div data-testid="search-empty">
            <EmptyState
              icon={Search}
              title={t('beads.search.empty.title')}
              body={t('beads.search.empty.body')}
            />
          </div>
        ) : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {issues.map(issue => (
              <SearchRow
                key={issue.id}
                issue={issue}
                isKeyboardSelected={issue.id === selectedRowId}
                onClick={() => onOpenIssue?.(issue.id)}
              />
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}

function SearchRow({
  issue,
  onClick,
  isKeyboardSelected,
}: {
  issue: IssueRow
  onClick: () => void
  /**
   * M5 keyboard navigation: when true, the row gets the same
   * "selected" visual the list / epic views use. The keyboard
   * hook walks search results the same way it walks list rows —
   * `[data-testid="issue-row"][data-issue-id]` — so the only
   * additional contract here is the `data-issue-id` attribute on
   * the `<li>`. Both `search-result-row` and `search-result-button`
   * carry the id so the hook's selector can find either DOM
   * ancestor.
   */
  isKeyboardSelected: boolean
}) {
  return (
    <KeyboardNavRow
      testid="search-result-row"
      rowId={issue.id}
      isSelected={isKeyboardSelected}
    >
      <button
        type="button"
        onClick={onClick}
        data-testid="search-result-button"
        data-issue-id={issue.id}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: space[3],
          backgroundColor: 'transparent',
          borderWidth: 0,
          paddingInline: 0,
          paddingBlock: 0,
          color: palette.textPrimary,
          fontFamily: type.fontFamily.sans,
          fontSize: type.fontSize.sm,
          cursor: 'pointer',
          flex: 1,
        }}
      >
        <PriorityDot priority={issue.priority} />
        <TypeIcon type={issue.issue_type} />
        <StatusPill status={issue.status} />
        <span style={titleStyle}>{issue.title}</span>
        <DependencyBadge
          blockedBy={issue.dependency_count}
          blocks={issue.dependent_count}
        />
      </button>
      <span style={idStyle}>{issue.id}</span>
    </KeyboardNavRow>
  )
}
