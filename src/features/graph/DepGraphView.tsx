/**
 * DepGraphView — SVG dependency graph for the active workspace.
 *
 * M3 R7 (see `docs/specs/m3-depgraph.md`):
 *   - Nodes: every issue in `bd list --all`
 *   - Edges: typed dependency links (blocks / parent-child /
 *     related / …)
 *   - Blocked nodes: status=blocked gets an accent border + fill
 *   - Pan / zoom: pointer drag pans, wheel zooms around the cursor
 *   - Click a node: calls `onOpenIssue(id)` — the parent router
 *     opens the issue detail drawer
 *
 * The view is intentionally read-only: add / remove dependencies
 * stays in `DependencyListView` inside the detail drawer. The graph
 * is for orientation, not mutation — Beads' cycle check (`bd dep
 * add` returns non-zero if a new edge would cycle) is the
 * authoritative gate, and we don't want to re-implement it.
 *
 * State onion (per AGENTS.md):
 *   - Graph data: TanStack Query (`['beads', 'graph', cwd]`)
 *   - Layout: `useGraphLayout` — ELK in a Web Worker
 *   - Pan / zoom: `useState` (component-local; no other component
 *     needs them)
 *   - No Zustand slice — pan/zoom is a per-view concern, lost on
 *     view switch by design (re-centring on view entry avoids the
 *     "stale zoom level" trap)
 *
 * Rendering: hand-rolled SVG, not `@xyflow/react` / React Flow.
 * See `depGraphLayout.ts` for the rationale + bundle math.
 */
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  CSSProperties,
  PointerEvent as ReactPointerEvent,
  WheelEvent as ReactWheelEvent,
} from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Network } from 'lucide-react'
import { commands } from '@/lib/tauri-bindings'
import type { Graph } from '@/lib/bindings'
import { palette, space, type } from '@/lib/design-tokens'
import { formatError } from '@/lib/error-format'
import { viewContainerStyle } from '@/lib/form-styles'
import { EmptyState } from '@/components/atoms'
import { visibleCriticalPath, filterGraph } from '@/lib/graph-analysis'
import { useGraphPrefsStore } from '@/store/graph-prefs-store'
import { useGraphLayout } from './useGraphLayout'
import { GraphCanvas } from './DepGraphCanvas'
import { GraphToolbar } from './DepGraphToolbar'
import { DepGraphLegend } from './DepGraphLegend'
import {
  centreOnLayout,
  panToShowNode,
  isBlockedNode,
  panByDrag,
  zoomAroundPoint,
} from './depGraphLayout'
import { ErrorNotice } from '@/components/atoms/ErrorNotice'
import { LoadingRows } from '@/components/atoms/LoadingRows'

export interface DepGraphViewProps {
  /** Repository root passed to `bdGraph`. */
  cwd: string
  /** Called when the user clicks a node. */
  onOpenIssue: (id: string) => void
}

const headerStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: space[2],
  padding: `${space[2]}px ${space[4]}px`,
  // Each figure stays on one line; a narrow pane wraps between them.
  whiteSpace: 'nowrap',
  fontSize: type.fontSize.sm,
  color: palette.textMuted,
  borderBottom: `1px solid ${palette.borderStrong}`,
  backgroundColor: palette.surface,
}

const loadingStyle: CSSProperties = {
  flex: 1,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  color: palette.textMuted,
  fontFamily: type.fontFamily.mono,
  fontSize: type.fontSize.sm,
}

const EMPTY_SET: ReadonlySet<string> = new Set()

const filteredEmptyStyle: CSSProperties = {
  padding: space[4],
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.sm,
  color: palette.textMuted,
}

export function DepGraphView({ cwd, onOpenIssue }: DepGraphViewProps) {
  const { t } = useTranslation()
  const { data, isLoading, error } = useQuery({
    queryKey: ['beads', 'graph', cwd],
    queryFn: async () => {
      const result = await commands.bdGraph(cwd)
      if (result.status === 'ok') return result.data
      throw result.error
    },
  })

  const graph: Graph | undefined = data
  const hideClosed = useGraphPrefsStore(s => s.hideClosed)
  const showCritical = useGraphPrefsStore(s => s.showCritical)
  const focusDepth = useGraphPrefsStore(s => s.focusDepth)
  const hideParentLinks = useGraphPrefsStore(s => s.hideParentLinks)
  const onlyConnected = useGraphPrefsStore(s => s.onlyConnected)
  const [focusId, setFocusId] = useState<string | null>(null)
  // What the view shows: closed issues hidden on request, or only
  // the neighbourhood of the focused issue (ignored when that issue
  // is gone). The layout runs in a worker (`useGraphLayout`), so a
  // big graph never blocks the UI.
  const visible = useMemo(
    () =>
      graph
        ? filterGraph(graph, {
            hideClosed,
            hideParentLinks,
            onlyConnected,
            focus: focusId !== null ? { id: focusId, depth: focusDepth } : null,
          })
        : null,
    [graph, hideClosed, hideParentLinks, onlyConnected, focusId, focusDepth]
  )
  const focusKnown =
    visible !== null && visible.nodes.some(n => n.id === focusId)
  const critical = useMemo(
    () =>
      graph && visible && showCritical
        ? visibleCriticalPath(graph.criticalPath ?? [], visible)
        : null,
    [graph, visible, showCritical]
  )
  const criticalIds: ReadonlySet<string> = new Set(critical?.ids ?? [])
  const criticalEdges: ReadonlySet<string> = critical?.edges ?? EMPTY_SET
  const { layout, pending, failed } = useGraphLayout(visible)

  // Pan / zoom — `useState` per the state-onion rule; nothing in
  // the Zustand store needs this. The transform is exposed on the
  // SVG via `data-pan-x` / `data-pan-y` / `data-zoom` so E2E can
  // assert without measuring pixels.
  const [panX, setPanX] = useState(0)
  const [panY, setPanY] = useState(0)
  const [zoom, setZoom] = useState(1)
  const [viewport, setViewport] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  })
  const containerRef = useRef<HTMLDivElement | null>(null)
  // The issue last opened from the graph. When the canvas shrinks
  // (the detail pane opens beside it), pan so that card stays in
  // view. The resize observer calls `keepOpenedVisibleRef`, which the
  // effect below keeps pointed at the current pan, zoom and layout;
  // pan and zoom by the user never move the view by themselves.
  const [openedId, setOpenedId] = useState<string | null>(null)
  const keepOpenedVisibleRef = useRef<
    ((size: { width: number; height: number }) => void) | null
  >(null)
  useLayoutEffect(() => {
    keepOpenedVisibleRef.current = size => {
      if (layout === null || openedId === null) return
      const node = layout.nodes.find(n => n.id === openedId)
      if (node === undefined) return
      const next = panToShowNode({ panX, panY, zoom }, size, node)
      if (next === null) return
      setPanX(next.panX)
      setPanY(next.panY)
    }
  })
  // The container mounts only once the worker layout arrives, so the
  // observer effect re-runs when the canvas appears.
  const hasCanvas = layout !== null

  // Observe the container's size. A ResizeObserver is the right
  // tool — CSS-driven size changes (sidebar collapse, window
  // resize, …) wouldn't otherwise re-centre the graph. The ref
  // pattern below keeps the observer's lifetime scoped to the
  // mounted container.
  // Layout effect: measure before paint so the first frame of a
  // freshly laid-out graph is already centred (nodes don't jump
  // under the pointer right after they appear).
  useLayoutEffect(() => {
    const el = containerRef.current
    if (el === null) return undefined
    setViewport({ width: el.clientWidth, height: el.clientHeight })
    const ro = new ResizeObserver(entries => {
      for (const entry of entries) {
        const r = entry.contentRect
        const size = { width: r.width, height: r.height }
        setViewport(size)
        keepOpenedVisibleRef.current?.(size)
      }
    })
    ro.observe(el)
    return () => {
      ro.disconnect()
    }
  }, [hasCanvas])

  // Centre the view once we have a valid layout AND a non-zero
  // viewport. We key this off a layout hash so a real data refresh
  // (file-watcher push) re-centres too; that matches the user's
  // mental model of "the graph is the data, not a stale picture".
  // useLayoutEffect (not useEffect) so the user doesn't see a
  // single frame at (0,0) before the centering commits.
  const layoutKey = layout
    ? `${layout.nodes.length}:${layout.edges.length}:${layout.width}:${layout.height}`
    : null
  const centredForRef = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (layout === null) return
    if (layoutKey === null) return
    if (viewport.width <= 0 || viewport.height <= 0) return
    if (centredForRef.current === layoutKey) return
    const centered = centreOnLayout(layout, viewport)
    setPanX(centered.panX)
    setPanY(centered.panY)
    setZoom(centered.zoom)
    centredForRef.current = layoutKey
  }, [layout, layoutKey, viewport])

  // Pointer drag state. Refs aren't needed: the drag is short and
  // re-creating these closures on every render is fine (React's
  // reconciler will skip the DOM no-op writes).
  const [dragStart, setDragStart] = useState<{
    x: number
    y: number
    panX: number
    panY: number
  } | null>(null)

  const handlePointerDown = (e: ReactPointerEvent<SVGSVGElement>): void => {
    // Ignore drags that start on a node — the node click handler
    // owns that interaction; dragging the canvas starts from the
    // background only.
    const target = e.target as Element | null
    if (target?.closest('[data-testid="graph-node"]') !== null) return
    setDragStart({ x: e.clientX, y: e.clientY, panX, panY })
  }

  const handlePointerMove = (e: ReactPointerEvent<SVGSVGElement>): void => {
    if (dragStart === null) return
    const next = panByDrag(
      dragStart,
      { dx: e.clientX - dragStart.x, dy: e.clientY - dragStart.y },
      zoom
    )
    setPanX(next.panX)
    setPanY(next.panY)
  }

  /** Toolbar zoom: around the centre of the canvas. */
  const handleZoom = (factor: number): void => {
    const centre = { x: viewport.width / 2, y: viewport.height / 2 }
    const next = zoomAroundPoint({ panX, panY, zoom }, centre, factor)
    setPanX(next.panX)
    setPanY(next.panY)
    setZoom(next.zoom)
  }

  const handlePointerUp = (): void => {
    setDragStart(null)
  }

  const handleWheel = (e: ReactWheelEvent<SVGSVGElement>): void => {
    // Prevent the page from scrolling while the user wheels over
    // the canvas — the wheel is reserved for zoom here.
    e.preventDefault()
    const rect = e.currentTarget.getBoundingClientRect()
    const cursor = { x: e.clientX - rect.left, y: e.clientY - rect.top }
    const delta = e.deltaY < 0 ? 1.1 : 1 / 1.1
    const next = zoomAroundPoint({ panX, panY, zoom }, cursor, delta)
    setPanX(next.panX)
    setPanY(next.panY)
    setZoom(next.zoom)
  }

  // Centre the view once we have a layout AND a viewport size —
  // the useLayoutEffect above handles this declaratively.

  if (failed) {
    return (
      <section data-testid="dep-graph-view" style={viewContainerStyle}>
        <ErrorNotice data-testid="graph-error" className="m-4">
          {t('beads.views.graph.layoutFailed')}
        </ErrorNotice>
      </section>
    )
  }
  if (isLoading || (graph && graph.nodes.length > 0 && layout === null)) {
    return (
      <section
        data-testid="dep-graph-view"
        style={viewContainerStyle}
        aria-busy="true"
      >
        <div style={loadingStyle}>
          {/* Centred in a row flex: the bars have no width of their own. */}
          <div className="w-full max-w-md px-6">
            <LoadingRows data-testid="graph-loading" />
          </div>
        </div>
      </section>
    )
  }
  if (error) {
    return (
      <section data-testid="dep-graph-view" style={viewContainerStyle}>
        <ErrorNotice data-testid="graph-error" className="m-4">
          {formatError(error)}
        </ErrorNotice>
      </section>
    )
  }
  if (!graph || !layout || graph.nodes.length === 0) {
    return (
      <section
        data-testid="dep-graph-view"
        style={viewContainerStyle}
        aria-label={t('beads.views.graph.title')}
      >
        <div
          data-testid="graph-empty"
          className="flex flex-1 items-center justify-center"
        >
          <EmptyState
            icon={Network}
            title={t('beads.views.graph.empty.title')}
            body={t('beads.views.graph.empty.body')}
          />
        </div>
      </section>
    )
  }

  const blockedCount = layout.nodes.filter(n => isBlockedNode(n.data)).length

  /** Toolbar "fit": back to the whole graph. */
  const handleFit = (): void => {
    const centered = centreOnLayout(layout, viewport)
    setPanX(centered.panX)
    setPanY(centered.panY)
    setZoom(centered.zoom)
  }

  return (
    <section
      data-testid="dep-graph-view"
      data-blocked-count={blockedCount}
      data-node-count={layout.nodes.length}
      data-edge-count={layout.edges.length}
      style={viewContainerStyle}
      aria-label={t('beads.views.graph.title')}
    >
      <div style={headerStyle} data-testid="graph-header">
        <span>
          {t('beads.views.graph.nodeCount', { count: layout.nodes.length })}
        </span>
        <span aria-hidden="true">·</span>
        <span>
          {t('beads.views.graph.edgeCount', { count: layout.edges.length })}
        </span>
        {blockedCount > 0 ? (
          <>
            <span aria-hidden="true">·</span>
            <span data-testid="graph-blocked-count">
              {t('beads.views.graph.blockedCount', { count: blockedCount })}
            </span>
          </>
        ) : null}
        {critical !== null && critical.ids.length > 0 ? (
          <>
            <span aria-hidden="true">·</span>
            <span data-testid="graph-critical-length">
              {t('beads.views.graph.criticalLength', {
                count: critical.ids.length,
              })}
            </span>
          </>
        ) : null}
        {pending ? (
          <span data-testid="graph-layout-pending">
            {t('beads.views.graph.layingOut')}
          </span>
        ) : null}
      </div>
      <GraphToolbar
        focusId={focusKnown ? focusId : null}
        onClearFocus={() => setFocusId(null)}
        onZoom={handleZoom}
        onFit={handleFit}
      />
      {layout.nodes.length === 0 ? (
        <p data-testid="graph-filtered-empty" style={filteredEmptyStyle}>
          {t('beads.views.graph.filteredEmpty')}
        </p>
      ) : null}
      <div
        style={{ flex: 1, minHeight: 0, position: 'relative' }}
        ref={containerRef}
      >
        <GraphCanvas
          layout={layout}
          viewport={viewport}
          panX={panX}
          panY={panY}
          zoom={zoom}
          isDragging={dragStart !== null}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onWheel={handleWheel}
          onNodeClick={id => {
            setOpenedId(id)
            onOpenIssue(id)
          }}
          onNodeFocus={setFocusId}
          criticalIds={criticalIds}
          criticalEdges={criticalEdges}
          focusId={focusKnown ? focusId : null}
        />
        {layout.nodes.length > 0 ? (
          <DepGraphLegend showCritical={showCritical} />
        ) : null}
      </div>
    </section>
  )
}
