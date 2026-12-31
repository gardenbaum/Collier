import { useTranslation } from 'react-i18next'
import { Maximize2, Minus, Plus } from 'lucide-react'
import { FOCUS_DEPTHS, useGraphPrefsStore } from '@/store/graph-prefs-store'

/** Zoom factor of one toolbar click. */
const ZOOM_STEP = 1.25

/** Graph options: hide closed, critical path, focus depth. */
const zoomButtonClass =
  'flex h-6 w-6 items-center justify-center rounded-[var(--radius)] border border-[color:var(--border)] hover:bg-[color:var(--sidebar-accent)]'

export function GraphToolbar({
  focusId,
  onClearFocus,
  onZoom,
  onFit,
}: {
  focusId: string | null
  onClearFocus: () => void
  onZoom: (factor: number) => void
  onFit: () => void
}) {
  const { t } = useTranslation()
  const hideClosed = useGraphPrefsStore(s => s.hideClosed)
  const showCritical = useGraphPrefsStore(s => s.showCritical)
  const focusDepth = useGraphPrefsStore(s => s.focusDepth)
  const hideParentLinks = useGraphPrefsStore(s => s.hideParentLinks)
  const onlyConnected = useGraphPrefsStore(s => s.onlyConnected)
  const prefs = () => useGraphPrefsStore.getState()
  return (
    <div
      data-testid="graph-toolbar"
      className="flex flex-wrap items-center gap-3 border-b border-[color:var(--border)] px-4 py-1.5 text-[12px]"
    >
      <label className="flex items-center gap-1.5">
        <input
          type="checkbox"
          data-testid="graph-hide-closed"
          checked={hideClosed}
          onChange={e => prefs().setHideClosed(e.target.checked)}
        />
        {t('beads.views.graph.hideClosed')}
      </label>
      <label className="flex items-center gap-1.5">
        <input
          type="checkbox"
          data-testid="graph-show-critical"
          checked={showCritical}
          onChange={e => prefs().setShowCritical(e.target.checked)}
        />
        {t('beads.views.graph.showCritical')}
      </label>
      <label className="flex items-center gap-1.5">
        <input
          type="checkbox"
          data-testid="graph-hide-parent-links"
          checked={hideParentLinks}
          onChange={e => prefs().setHideParentLinks(e.target.checked)}
        />
        {t('beads.views.graph.hideParentLinks')}
      </label>
      <label className="flex items-center gap-1.5">
        <input
          type="checkbox"
          data-testid="graph-only-connected"
          checked={onlyConnected}
          onChange={e => prefs().setOnlyConnected(e.target.checked)}
        />
        {t('beads.views.graph.onlyConnected')}
      </label>
      <label className="flex items-center gap-1.5">
        {t('beads.views.graph.focusDepth')}
        <select
          data-testid="graph-focus-depth"
          value={focusDepth}
          onChange={e => prefs().setFocusDepth(Number(e.target.value))}
          className="rounded-[var(--radius)] border border-[color:var(--border)] bg-transparent px-1 py-0.5"
        >
          {FOCUS_DEPTHS.map(depth => (
            <option key={depth} value={depth}>
              {depth}
            </option>
          ))}
        </select>
      </label>
      {focusId !== null ? (
        <span className="flex items-center gap-1.5" data-testid="graph-focus">
          {t('beads.views.graph.focusOn', { id: focusId })}
          <button
            type="button"
            data-testid="graph-focus-clear"
            onClick={onClearFocus}
            className="rounded-[var(--radius)] px-1.5 py-0.5 hover:bg-[color:var(--sidebar-accent)]"
          >
            {t('beads.views.graph.focusClear')}
          </button>
        </span>
      ) : (
        <span
          className="text-[color:var(--muted-foreground)]"
          title={t('beads.views.graph.focusHintTitle')}
          data-testid="graph-focus-hint"
        >
          {t('beads.views.graph.focusHint')}
        </span>
      )}
      <span className="ml-auto flex items-center gap-1">
        <button
          type="button"
          data-testid="graph-zoom-out"
          aria-label={t('beads.views.graph.zoomOut')}
          title={t('beads.views.graph.zoomOut')}
          onClick={() => onZoom(1 / ZOOM_STEP)}
          className={zoomButtonClass}
        >
          <Minus size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          data-testid="graph-zoom-in"
          aria-label={t('beads.views.graph.zoomIn')}
          title={t('beads.views.graph.zoomIn')}
          onClick={() => onZoom(ZOOM_STEP)}
          className={zoomButtonClass}
        >
          <Plus size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          data-testid="graph-zoom-fit"
          aria-label={t('beads.views.graph.zoomFit')}
          title={t('beads.views.graph.zoomFit')}
          onClick={onFit}
          className={zoomButtonClass}
        >
          <Maximize2 size={14} aria-hidden="true" />
        </button>
      </span>
    </div>
  )
}
