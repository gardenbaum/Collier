/**
 * IssueDetailView — the detail of a single Beads issue: a header, then
 * six foldable sections stacked in one scroll area (Description, Deps,
 * Comments, History, Origin, State). They used to be tabs; stacked,
 * the reader reaches everything by scrolling and folds away what they
 * don't need (`DetailSection`, open state in `detail-sections-store`).
 *
 * Sections that cost their own `bd` call load only while open and once
 * they scrolled near the visible area (`useNearViewport`), so moving
 * the cursor through the table does not fire them for every row.
 *
 * State onion (per AGENTS.md):
 *   - Local UI state (comment textarea) → `useState`
 *   - Which sections are open (across issues and sessions) → Zustand
 *   - Persistent data (bd commands) → TanStack Query
 *
 * Hard-edged Bauhaus: mono only, hard edges, inline `style` with design
 * tokens. The brand colour is reserved for destructive + P0 per AC-14;
 * this component never reaches for it. No animations, no transitions,
 * no shadow, no radius.
 *
 * The Deps section renders the sectioned dependency list (T27/T30/T31). Its
 * `['beads', 'depList', cwd, id]` query is seeded from the `bd show`
 * result (see `showQuery`), so the section renders at once
 * instead of waiting for a second `bd show` subprocess (Collier-40m).
 */
import type { CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { issueShowQuery } from '@/lib/issue-show-query'
import { commands } from '@/lib/tauri-bindings'
import { palette, space, type } from '@/lib/design-tokens'
import { formatBdError } from '@/lib/error-format'
import { HistoryTab } from './HistoryTab'
import { FavoriteToggle } from './FavoriteToggle'
import { DependencyListView } from '../dependencies/DependencyListView'
import {
  depListQuery,
  dependentsQuery,
} from '../dependencies/dependency-queries'
import { IssuePropertyGrid } from './IssuePropertyGrid'
import { IssueActions } from './IssueActions'
import { IssueReplaceForm } from './IssueReplaceForm'
import { CopyIssueLink } from './CopyIssueLink'
import { IssueRenameId } from './IssueRenameId'
import { IssueLabelsEdit } from './IssueLabelsEdit'
import { ProvenanceTab } from './ProvenanceTab'
import { StateTab } from './StateTab'
import { CommentsTab, DescriptionTab } from './IssueDetailTabs'
import { DetailSection, WhenNearViewport } from './DetailSection'
import { useNearViewport } from '@/hooks/use-near-viewport'
import {
  DETAIL_SECTIONS,
  useDetailSectionsStore,
  type DetailSection as DetailSectionId,
} from '@/store/detail-sections-store'

const DETAIL_SECTION_ORDER = DETAIL_SECTIONS

const SECTION_LABELS: Record<DetailSectionId, string> = {
  description: 'beads.issueDetail.tabs.description',
  deps: 'beads.issueDetail.tabs.deps',
  comments: 'beads.issueDetail.tabs.comments',
  history: 'beads.issueDetail.tabs.history',
  origin: 'beads.issueDetail.tabs.origin',
  state: 'beads.issueDetail.tabs.state',
}

export interface IssueDetailViewProps {
  /** Repository root. Passed to all 4 commands. */
  cwd: string
  /** The issue id to display. */
  issueId: string
  /**
   * Optional nav hook for dependency links. The Deps tab is a
   * placeholder for Wave 4 — when it lands, it will call this to
   * navigate to a blocking issue. Not used by 16b.
   */
  onOpenIssue?: (id: string) => void
  /** Fires after the issue was deleted from the drawer's actions. */
  onDeleted?: () => void
}

export function IssueDetailView({
  cwd,
  issueId,
  onOpenIssue,
  onDeleted,
}: IssueDetailViewProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const openSections = useDetailSectionsStore(state => state.open)
  const toggleSection = useDetailSectionsStore(state => state.toggle)
  // Same key the editors use below: a draft never carries over to the
  // next issue, and the deferred sections load again for it.
  const editorKey = `${cwd}|${issueId}`
  const [commentsRef, commentsNear] = useNearViewport<HTMLDivElement>(editorKey)

  // Description tab query — fires on mount. Issue is the core data
  // shared by the header and the Description tab body. The options
  // (and the Deps-tab seeding) live in `issue-show-query`, which the
  // pane's neighbour prefetch shares.
  const showQuery = useQuery(issueShowQuery(queryClient, cwd, issueId))

  // Read-only views of the dependency list's queries: they never
  // fetch here, the list (once open) does.
  const depsCache = useQuery({
    ...depListQuery(cwd, issueId),
    enabled: false,
  })
  const dependentsCache = useQuery({
    ...dependentsQuery(cwd, issueId),
    enabled: false,
  })
  // Comments query — lazy. It fires only while the section is open
  // and has scrolled near the visible area, so moving the cursor
  // through the table with a long description costs no `bd comments`.
  const commentsQuery = useQuery({
    queryKey: ['beads', 'comments', cwd, issueId],
    queryFn: async () => {
      const result = await commands.bdComments(cwd, issueId)
      if (result.status === 'ok') return result.data
      throw result.error
    },
    enabled: openSections.comments && commentsNear,
  })

  const addCommentMutation = useMutation({
    mutationFn: async (body: string) => {
      const result = await commands.bdAddComment(cwd, issueId, body)
      if (result.status === 'ok') return result.data
      throw result.error
    },
    onSuccess: () => {
      // ponytail: invalidate then refetch. `invalidateQueries` alone
      // would be enough for the next mount; `refetch` covers the
      // "user is staring at the Comments tab right now" case.
      queryClient.invalidateQueries({
        queryKey: ['beads', 'comments', cwd, issueId],
      })
      void commentsQuery.refetch()
    },
  })

  const issue = showQuery.data
  // The pane beside the table reuses this view while the cursor moves.
  // Editors with a draft (description, labels, the action forms) are
  // keyed by issue so a draft never carries over to the next issue;
  // which sections are open is kept. Siblings need distinct keys: two
  // siblings with the same key make React keep the old element beside
  // the new.

  const placeholder = (
    <div style={placeholderStyle}>{t('beads.issueDetail.loading')}</div>
  )

  const sectionCount = (section: DetailSectionId): number | undefined => {
    if (!issue) return undefined
    // Count what the list shows once it has loaded; bd's summary
    // counts can disagree with the edges listed (parent, related).
    if (section === 'deps') {
      // A list fetched before the latest `bd show` (folded section,
      // change from outside) is older than bd's counts: use those.
      const listed = (cache: typeof depsCache, fallback: number) =>
        cache.data !== undefined &&
        cache.dataUpdatedAt >= showQuery.dataUpdatedAt
          ? cache.data.length
          : fallback
      return (
        listed(
          depsCache,
          issue.dependencies?.length ?? issue.dependency_count ?? 0
        ) + listed(dependentsCache, issue.dependent_count ?? 0)
      )
    }
    if (section === 'comments')
      return commentsQuery.data?.length ?? issue.comment_count
    return undefined
  }

  const renderSection = (section: DetailSectionId) => {
    switch (section) {
      case 'description':
        return (
          <DescriptionTab
            key={`description|${editorKey}`}
            cwd={cwd}
            issue={issue}
            showQuery={showQuery}
          />
        )
      case 'deps':
        return (
          <DependencyListView
            cwd={cwd}
            issueId={issueId}
            onOpenIssue={
              onOpenIssue ??
              (() => {
                // Standalone use: no navigation.
              })
            }
          />
        )
      case 'comments':
        return (
          <div ref={commentsRef}>
            <CommentsTab
              key={`comments|${editorKey}`}
              query={commentsQuery}
              mutation={addCommentMutation}
            />
          </div>
        )
      case 'history':
        return (
          <WhenNearViewport resetKey={editorKey} placeholder={placeholder}>
            <HistoryTab
              key={`history|${editorKey}`}
              cwd={cwd}
              issueId={issueId}
            />
          </WhenNearViewport>
        )
      case 'origin':
        return (
          <WhenNearViewport resetKey={editorKey} placeholder={placeholder}>
            <ProvenanceTab
              key={`origin|${editorKey}`}
              cwd={cwd}
              issueId={issueId}
            />
          </WhenNearViewport>
        )
      case 'state':
        return (
          <WhenNearViewport resetKey={editorKey} placeholder={placeholder}>
            <StateTab key={issueId} cwd={cwd} issueId={issueId} />
          </WhenNearViewport>
        )
    }
  }

  // ponytail: this component used to wrap its body in a full-viewport
  // `position: fixed; inset: 0; z-index: 50` overlay. That made sense
  // when IssueDetailView was the top-level drawer, but the production
  // surface nests it inside `IssueDetailDrawer` which already provides
  // the backdrop overlay. The inner overlay sat on top of the drawer's
  // own children (z-index 50 > the tabs' auto), and WebDriverIO's
  // click-intercept check on the r4-detail E2E failed every tab click
  // because the click was always on the inner overlay's background.
  // The wrapper is now a plain flex-column container; the parent
  // (IssueDetailDrawer's panel) supplies the backdrop, the close
  // button, and the focus trap. This view is only ever mounted inside
  // that drawer, so it deliberately renders no close button of its own
  // (a second one used to sit directly below the drawer's): the
  // drawer's button is the one `useDialogA11y` focuses on open, and
  // Escape is handled by the same hook. For the same reason the inner
  // surface is a plain container, not a second `role="dialog"`: the
  // drawer panel is the one modal dialog screen readers announce.
  return (
    <div data-testid="issue-detail-view" style={detailViewContainerStyle}>
      <div style={drawerStyle}>
        <header data-testid="issue-detail-header" style={headerStyle}>
          <span style={idStyle}>
            <span data-testid="issue-detail-id">{issueId}</span>
            <CopyIssueLink cwd={cwd} issueId={issueId} />
            <FavoriteToggle cwd={cwd} issueId={issueId} />
            <IssueRenameId
              key={`${cwd}|${issueId}`}
              cwd={cwd}
              issueId={issueId}
            />
          </span>

          {showQuery.isLoading ? (
            <div style={titleStyle}>{t('beads.issueDetail.loading')}</div>
          ) : showQuery.isError ? (
            <div style={titleStyle}>
              {t('beads.issueDetail.loadFailed', {
                error: formatBdError(showQuery.error),
              })}
            </div>
          ) : issue ? (
            <>
              <h1 style={titleStyle}>{issue.title}</h1>
              <IssuePropertyGrid cwd={cwd} issue={issue} />
              <IssueLabelsEdit
                key={`labels|${editorKey}`}
                cwd={cwd}
                issue={issue}
              />
              <IssueActions
                key={`actions|${editorKey}`}
                cwd={cwd}
                issue={issue}
                onDeleted={
                  onDeleted ??
                  (() => {
                    // Standalone use: nothing to close.
                  })
                }
              />
              <IssueReplaceForm
                key={`${cwd}|${issue.id}`}
                cwd={cwd}
                issue={issue}
              />
            </>
          ) : null}
        </header>

        {DETAIL_SECTION_ORDER.map(section => (
          <DetailSection
            key={section}
            id={section}
            title={t(SECTION_LABELS[section])}
            count={sectionCount(section)}
            open={openSections[section]}
            onToggle={() => toggleSection(section)}
          >
            {renderSection(section)}
          </DetailSection>
        ))}
      </div>
    </div>
  )
}

// Plain flex-column container for the IssueDetailView body. Used as
// the `data-testid="issue-detail-view"` wrapper now that the
// full-viewport `overlayStyle` lives on the parent IssueDetailDrawer's
// overlay (see the comment at the render site). Keeping the inner
// flex-column means the header / nav / section stack vertically the
// same way they did when the wrapper was a flex container, but without
// the `position: fixed; inset: 0` that used to swallow tab clicks
// inside the nested IssueDetailDrawer.
const detailViewContainerStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  minHeight: '100%',
}

const drawerStyle: CSSProperties = {
  // ponytail: the standalone IssueDetailView (used in unit tests +
  // any future direct consumer) still wants a fixed 600px surface,
  // but when the component is nested inside the IssueDetailDrawer's
  // 480px panel, the maxWidth = 100% clamp wins and the drawer fits
  // inside the parent instead of overflowing past the close button.
  // The old `maxWidth: '90vw'` was sized against the viewport, not
  // the parent, so the 600px aside extended 120px past the panel
  // — putting the close button outside the panel's overflow region
  // and triggering `element not interactable` in the r3/r4 e2e.
  width: 600,
  maxWidth: '100%',
  minHeight: '100%',
  backgroundColor: palette.bg,
  borderLeft: `1px solid ${palette.border}`,
  display: 'flex',
  flexDirection: 'column',
  color: palette.textPrimary,
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.sm,
  lineHeight: type.lineHeight.normal,
  // No scroll container of its own: the pane / drawer around it
  // scrolls, header and sections together (in the narrow pane the
  // header would otherwise eat half the height for good). `clip`
  // rather than `hidden`, which would make this box the scroll
  // container of the sticky section headings and pin them nowhere.
  overflowX: 'clip',
}

const headerStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: space[2],
  padding: space[4],
  borderBottom: `1px solid ${palette.border}`,
}

const idStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: 6,
  fontFamily: 'ui-monospace, SFMono-Regular, monospace',
  fontSize: type.fontSize.xs,
  color: palette.textMuted,
}

const titleStyle: CSSProperties = {
  fontSize: type.fontSize.xl,
  fontWeight: type.fontWeight.bold,
  lineHeight: type.lineHeight.tight,
  margin: 0,
  color: palette.textPrimary,
}

const placeholderStyle: CSSProperties = {
  color: palette.textMuted,
  paddingBlock: space[2],
}
