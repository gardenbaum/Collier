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
import { Maximize2, Minus, Network, Plus } from 'lucide-react'
import { commands } from '@/lib/tauri-bindings'
import type { Graph, GraphNode } from '@/lib/bindings'
import { palette, radius, space, type } from '@/lib/design-tokens'
import { formatError } from '@/lib/error-format'
import { viewContainerStyle } from '@/lib/form-styles'
import { EmptyState } from '@/components/atoms'
import {
  criticalEdgeKey,
  visibleCriticalPath,
  filterGraph,
} from '@/lib/graph-analysis'
import { FOCUS_DEPTHS, useGraphPrefsStore } from '@/store/graph-prefs-store'
import { useGraphLayout } from './useGraphLayout'
import {
  centreOnLayout,
  edgeKind,
  isBlockedNode,
  NODE_HEIGHT,
  NODE_WIDTH,
  panByDrag,
  viewBoxFor,
  zoomAroundPoint,
  type LaidOutEdge,
  type LaidOutGraph,
  type LaidOutNode,
} from './depGraphLayout'

export interface DepGraphViewProps {
  /** Repository root passed to `bdGraph`. */
  cwd: string
  /** Called when the user clicks a node. */
  onOpenIssue: (id: string) => void
}

const svgStyle: CSSProperties = {
  // Position the SVG absolutely inside the (position: relative,
  // flex: 1) container so the SVG fills the remaining viewport
  // height. Without `position: absolute` an SVG with a viewBox
  // collapses to viewBox-aspect-ratio height once `width: 100%`
  // has been applied — see CI screenshots of the M3 R7 E2E run:
  // the canvas rendered ~68px tall in a 500px+ tall slot and
  // the first graph node reported "element not interactable"
  // because its bounding box was below WebDriver's hit-test
  // floor. `inset: 0` makes the SVG fill the container
  // regardless of viewBox aspect ratio.
  position: 'absolute',
  inset: 0,
  display: 'block',
  cursor: 'grab',
  touchAction: 'none',
  userSelect: 'none',
}

const svgStyleDragging: CSSProperties = {
  ...svgStyle,
  cursor: 'grabbing',
}

const headerStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: space[2],
  padding: `${space[2]}px ${space[4]}px`,
  fontFamily: type.fontFamily.mono,
  fontSize: type.fontSize.xs,
  color: palette.textMuted,
  borderBottom: `1px solid ${palette.borderStrong}`,
  backgroundColor: palette.surface,
}

const errorStyle: CSSProperties = {
  fontSize: type.fontSize.sm,
  color: palette.danger,
  padding: space[4],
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

/**
 * Truncate a title to the node's inner width. Two-line titles
 * render; longer ones get an ellipsis on the second line. The
 * layout picks `NODE_WIDTH` to fit ~30 chars; truncation keeps
 * the layout deterministic regardless of title length.
 */
function truncateTitle(title: string): string {
  if (title.length <= 30) return title
  return `${title.slice(0, 29)}…`
}

/** Width of the status bar on a card's left edge. */
const STATUS_BAR_WIDTH = 5

/** Colour of a card's status bar, so the status reads at any zoom. */
function statusColour(status: GraphNode['status']): string {
  switch (status) {
    case 'in_progress':
      return palette.statusInProgress
    case 'blocked':
      return palette.statusBlocked
    case 'closed':
      return palette.statusClosed
    case 'deferred':
      return palette.statusDeferred
    default:
      return palette.success
  }
}

/** Style for a node on the critical path: a heavy accent outline. */
const criticalRectStyle: CSSProperties = {
  stroke: palette.accent,
  strokeWidth: 3,
}

/** Style for the rect of a single node, given its status. */
function nodeRectStyle(node: GraphNode): CSSProperties {
  const blocked = isBlockedNode(node)
  // Cards sit on `palette.bg`: `surfaceHigh` keeps them clearly
  // lighter than the canvas in the dark theme (the old `surface`
  // fill was #141414 on #0a0a0a and vanished at low zoom).
  if (blocked) {
    return {
      fill: palette.warningMuted,
      stroke: palette.statusBlocked,
      strokeWidth: 2,
    }
  }
  if (node.status === 'closed') {
    return {
      fill: palette.surfaceAlt,
      stroke: palette.borderStrong,
      strokeWidth: 1.5,
    }
  }
  return {
    fill: palette.surfaceHigh,
    stroke: palette.textMuted,
    strokeWidth: 1.5,
  }
}

/**
 * Convert a snake_case DependencyType (`parent_child`,
 * `discovered_from`, `conditional_blocks`, …) to the kebab-case form
 * `bd` itself uses on the CLI (`parent-child`, `discovered-from`,
 * …). The frontend serializes the enum in snake_case (the Rust
 * serde `rename_all = "snake_case"` default) so the wire format is
 * stable across both shapes; the DOM attribute that the E2E spec
 * matches on, however, uses the kebab-case form to mirror the CLI
 * contract. Keep this aligned with `DependencyType` in
 * `src/lib/bindings.ts`.
 */
function toKebab(depType: string): string {
  return depType.replace(/_/g, '-')
}

/** Style for an edge given its kind. */
function edgeStrokeStyle(kind: 'blocker' | 'parent' | 'related'): {
  stroke: string
  strokeWidth: number
  strokeDasharray: string | undefined
} {
  switch (kind) {
    case 'blocker':
      return {
        stroke: palette.statusBlocked,
        strokeWidth: 2,
        strokeDasharray: undefined,
      }
    case 'parent':
      return {
        stroke: palette.textSecondary,
        strokeWidth: 2,
        strokeDasharray: undefined,
      }
    case 'related':
      return {
        stroke: palette.textMuted,
        strokeWidth: 1.5,
        strokeDasharray: '5 4',
      }
  }
}

/**
 * Convert a polyline (sequence of layout-coordinate points) into
 * an SVG `path` `d` attribute, ending with a short arrow head at
 * the last point so the directed edge is visually unambiguous.
 *
 * The arrow head is a fixed 8px line, drawn along the direction
 * of the last segment so it tracks turns in the polyline.
 */
function polylinePath(points: readonly { x: number; y: number }[]): string {
  if (points.length === 0) return ''
  const first = points[0]
  if (!first) return ''
  let d = `M ${first.x} ${first.y}`
  for (let i = 1; i < points.length; i++) {
    const p = points[i]
    if (!p) continue
    d += ` L ${p.x} ${p.y}`
  }
  return d
}

/**
 * Build the polyline for the arrow head: two short segments from
 * the last point, offset by ±150° from the last segment direction.
 * Returns an SVG `path` `d` string, or empty string for a degenerate
 * edge (single-point polyline).
 */
function arrowHeadPath(points: readonly { x: number; y: number }[]): string {
  if (points.length < 2) return ''
  const last = points[points.length - 1]
  const prev = points[points.length - 2]
  if (!last || !prev) return ''
  const dx = last.x - prev.x
  const dy = last.y - prev.y
  const len = Math.hypot(dx, dy)
  if (len === 0) return ''
  // Unit vector of the incoming segment.
  const ux = dx / len
  const uy = dy / len
  // Arrow head: 10 units long, splayed 30° back from the tip.
  const headLen = 10
  const headSpread = Math.PI / 6
  const cosA = Math.cos(Math.PI - headSpread)
  const sinA = Math.sin(Math.PI - headSpread)
  // Rotate (ux,uy) by +150° and -150° to get the two barbs.
  const a1x = ux * cosA - uy * sinA
  const a1y = ux * sinA + uy * cosA
  const a2x = ux * cosA + uy * sinA
  const a2y = -ux * sinA + uy * cosA
  const p1 = { x: last.x + a1x * headLen, y: last.y + a1y * headLen }
  const p2 = { x: last.x + a2x * headLen, y: last.y + a2y * headLen }
  return `M ${last.x} ${last.y} L ${p1.x} ${p1.y} M ${last.x} ${last.y} L ${p2.x} ${p2.y}`
}

/**
 * Render the full SVG: pan/zoom viewport wraps a translated,
 * scaled group containing every edge + every node. Pointer drag
 * on the canvas pans; wheel zooms around the cursor.
 */
function GraphCanvas({
  layout,
  viewport,
  panX,
  panY,
  zoom,
  isDragging,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onWheel,
  onNodeClick,
  onNodeFocus,
  criticalIds,
  criticalEdges,
  focusId,
}: {
  layout: LaidOutGraph
  viewport: { width: number; height: number }
  criticalIds: ReadonlySet<string>
  criticalEdges: ReadonlySet<string>
  focusId: string | null
  onNodeFocus: (id: string) => void
  panX: number
  panY: number
  zoom: number
  isDragging: boolean
  onPointerDown: (e: ReactPointerEvent<SVGSVGElement>) => void
  onPointerMove: (e: ReactPointerEvent<SVGSVGElement>) => void
  onPointerUp: (e: ReactPointerEvent<SVGSVGElement>) => void
  onWheel: (e: ReactWheelEvent<SVGSVGElement>) => void
  onNodeClick: (id: string) => void
}) {
  return (
    <svg
      data-testid="graph-canvas"
      data-pan-x={panX}
      data-pan-y={panY}
      data-zoom={zoom}
      width="100%"
      height="100%"
      viewBox={viewBoxFor({ panX, panY, zoom }, viewport)}
      preserveAspectRatio="xMinYMin meet"
      style={isDragging ? svgStyleDragging : svgStyle}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onWheel={onWheel}
    >
      {/* Edges first so nodes draw on top of any line that crosses
          them — visually a node "covers" an incoming arrow tip. */}
      <g data-testid="graph-edges">
        {layout.edges.map((edge: LaidOutEdge) => {
          const kind = edgeKind(edge.depType)
          const critical = criticalEdges.has(
            criticalEdgeKey(edge.source, edge.target)
          )
          const style = critical
            ? {
                ...edgeStrokeStyle(kind),
                stroke: palette.accent,
                strokeWidth: 3,
              }
            : edgeStrokeStyle(kind)
          if (edge.points.length === 0) return null
          return (
            <g
              key={`${edge.source}->${edge.target}:${edge.depType}`}
              data-testid="graph-edge"
              data-source={edge.source}
              data-target={edge.target}
              data-dep-type={toKebab(edge.depType)}
              data-kind={kind}
              data-critical={critical ? 'true' : 'false'}
            >
              <path
                d={polylinePath(edge.points)}
                fill="none"
                style={{ stroke: style.stroke }}
                strokeWidth={style.strokeWidth}
                strokeDasharray={style.strokeDasharray}
              />
              <path
                d={arrowHeadPath(edge.points)}
                fill="none"
                style={{ stroke: style.stroke }}
                strokeWidth={style.strokeWidth}
                strokeDasharray={style.strokeDasharray}
              />
            </g>
          )
        })}
      </g>
      <g data-testid="graph-nodes">
        {layout.nodes.map((node: LaidOutNode) => {
          const blocked = isBlockedNode(node.data)
          const critical = criticalIds.has(node.id)
          const rectStyle = critical
            ? { ...nodeRectStyle(node.data), ...criticalRectStyle }
            : nodeRectStyle(node.data)
          const halfW = NODE_WIDTH / 2
          const halfH = NODE_HEIGHT / 2
          // The <rect> is the click target — it carries the
          // data attributes + onClick + role/aria so WebDriver's
          // hit-testing lands on a paintable element instead of
          // an SVG <g> (which WebKitWebDriver treats as
          // non-interactable; see CI run 28147868610). The <g>
          // stays as a layout container for the rect + text
          // children so the transform applies to all three at
          // once.
          return (
            <g key={node.id} transform={`translate(${node.x}, ${node.y})`}>
              <rect
                x={-halfW}
                y={-halfH}
                width={NODE_WIDTH}
                height={NODE_HEIGHT}
                rx={radius.sm}
                ry={radius.sm}
                style={{ ...rectStyle, cursor: 'pointer' }}
                data-testid="graph-node"
                data-node-id={node.id}
                data-status={node.data.status}
                data-issue-type={node.data.issueType}
                data-blocked={blocked ? 'true' : 'false'}
                data-critical={critical ? 'true' : 'false'}
                data-focus={focusId === node.id ? 'true' : 'false'}
                role="button"
                tabIndex={0}
                aria-label={`Open issue ${node.id}`}
                onClick={event => {
                  if (event.altKey) onNodeFocus(node.id)
                  else onNodeClick(node.id)
                }}
                onKeyDown={event => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    onNodeClick(node.id)
                  } else if (event.key === 'f' || event.key === 'F') {
                    event.preventDefault()
                    onNodeFocus(node.id)
                  }
                }}
              />
              <rect
                x={-halfW}
                y={-halfH}
                width={STATUS_BAR_WIDTH}
                height={NODE_HEIGHT}
                rx={radius.sm}
                ry={radius.sm}
                style={{
                  fill: statusColour(node.data.status),
                  pointerEvents: 'none',
                }}
                data-testid="graph-node-status"
              />
              <text
                x={-halfW + 14}
                y={-halfH + 22}
                style={{
                  fontFamily: type.fontFamily.mono,
                  fontSize: type.fontSize.xs,
                  fill: palette.textSecondary,
                  pointerEvents: 'none',
                }}
              >
                {node.id}
              </text>
              <text
                x={-halfW + 14}
                y={-halfH + 42}
                style={{
                  fontFamily: type.fontFamily.sans,
                  fontSize: type.fontSize.sm,
                  fill:
                    node.data.status === 'closed'
                      ? palette.textSecondary
                      : palette.textPrimary,
                  pointerEvents: 'none',
                }}
              >
                {truncateTitle(node.data.title)}
              </text>
            </g>
          )
        })}
      </g>
    </svg>
  )
}

const EMPTY_SET: ReadonlySet<string> = new Set()

/** Zoom factor of one toolbar click. */
const ZOOM_STEP = 1.25

const filteredEmptyStyle: CSSProperties = {
  padding: space[4],
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.sm,
  color: palette.textMuted,
}

/** Graph options: hide closed, critical path, focus depth. */
const zoomButtonClass =
  'flex h-6 w-6 items-center justify-center rounded-[var(--radius)] border border-[color:var(--border)] hover:bg-[color:var(--sidebar-accent)]'

function GraphToolbar({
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
        <span className="text-[color:var(--muted-foreground)]">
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
            focus: focusId !== null ? { id: focusId, depth: focusDepth } : null,
          })
        : null,
    [graph, hideClosed, focusId, focusDepth]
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
        setViewport({ width: r.width, height: r.height })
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
        <div style={errorStyle} data-testid="graph-error" role="alert">
          {t('beads.views.graph.layoutFailed')}
        </div>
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
        <div style={loadingStyle} data-testid="graph-loading">
          Loading…
        </div>
      </section>
    )
  }
  if (error) {
    return (
      <section data-testid="dep-graph-view" style={viewContainerStyle}>
        <div style={errorStyle} data-testid="graph-error" role="alert">
          {formatError(error)}
        </div>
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
          onNodeClick={onOpenIssue}
          onNodeFocus={setFocusId}
          criticalIds={criticalIds}
          criticalEdges={criticalEdges}
          focusId={focusKnown ? focusId : null}
        />
      </div>
    </section>
  )
}
