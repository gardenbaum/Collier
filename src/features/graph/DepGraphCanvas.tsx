import type {
  CSSProperties,
  PointerEvent as ReactPointerEvent,
  WheelEvent as ReactWheelEvent,
} from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { GraphNode } from '@/lib/bindings'
import { palette, radius, type } from '@/lib/design-tokens'
import { statusLabel } from '@/lib/issue-labels'
import { TypeGlyph } from '@/features/issues/badges/TypeGlyph'
import { criticalEdgeKey } from '@/lib/graph-analysis'
import {
  idCharsBeside,
  edgeKind,
  edgeStrokeStyle,
  isBlockedNode,
  NODE_HEIGHT,
  NODE_WIDTH,
  viewBoxFor,
  visibleGraph,
  type LaidOutEdge,
  type LaidOutGraph,
  type LaidOutNode,
} from './depGraphLayout'

/** The graph's SVG: nodes, edges, critical path and focus ring. */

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

/**
 * Truncate a text to a number of characters with an ellipsis. SVG
 * text does not wrap or clip by itself; the card is `NODE_WIDTH`
 * wide, which fits about 26 title characters at 14 px. The full
 * title is in the card's tooltip.
 */
function truncate(text: string, max: number): string {
  if (text.length <= max) return text
  return `${text.slice(0, max - 1)}…`
}

/** Characters of the title that fit on a card. */
const TITLE_CHARS = 26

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
export function GraphCanvas({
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
  const { t } = useTranslation()
  // The node that holds keyboard focus stays drawn even when panned out
  // of view, or Tab would lose its place when culling removes it.
  const [focusedNode, setFocusedNode] = useState<string | null>(null)
  const keep = new Set(
    [focusId, focusedNode].filter((id): id is string => id !== null)
  )
  const visible = visibleGraph(layout, { panX, panY, zoom }, viewport, keep)
  return (
    <svg
      data-testid="graph-canvas"
      data-pan-x={panX}
      data-pan-y={panY}
      data-zoom={zoom}
      data-drawn-nodes={visible.nodes.length}
      data-detail={visible.detail ? 'true' : 'false'}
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
        {visible.edges.map((edge: LaidOutEdge) => {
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
        {visible.nodes.map((node: LaidOutNode) => {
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
          const closed = node.data.status === 'closed'
          const status = statusLabel(t, node.data.status)
          return (
            <g
              key={node.id}
              transform={`translate(${node.x}, ${node.y})`}
              // Done work recedes; it still shows where it came from.
              opacity={closed ? 0.55 : 1}
            >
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
                aria-label={t('beads.views.graph.nodeAria', {
                  id: node.id,
                  title: node.data.title,
                  status,
                })}
                onClick={event => {
                  if (event.altKey) onNodeFocus(node.id)
                  else onNodeClick(node.id)
                }}
                onFocus={() => setFocusedNode(node.id)}
                onBlur={() =>
                  setFocusedNode(current =>
                    current === node.id ? null : current
                  )
                }
                onKeyDown={event => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    onNodeClick(node.id)
                  } else if (event.key === 'f' || event.key === 'F') {
                    event.preventDefault()
                    onNodeFocus(node.id)
                  }
                }}
              >
                <title>{`${node.id} · ${node.data.title} · ${status}`}</title>
              </rect>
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
              {visible.detail ? (
                <>
                  <TypeGlyph
                    type={node.data.issueType}
                    x={-halfW + 14}
                    y={-halfH + 10}
                    width={14}
                    height={14}
                    aria-hidden="true"
                    style={{
                      color: palette.textSecondary,
                      pointerEvents: 'none',
                    }}
                  />
                  <text
                    x={-halfW + 34}
                    y={-halfH + 22}
                    style={{
                      fontFamily: type.fontFamily.mono,
                      fontSize: type.fontSize.sm,
                      fill: palette.textSecondary,
                      pointerEvents: 'none',
                    }}
                  >
                    {truncate(node.id, idCharsBeside(status))}
                  </text>
                  {/* Status as words, not only as the bar's colour. */}
                  <text
                    x={halfW - 10}
                    y={-halfH + 22}
                    textAnchor="end"
                    data-testid="graph-node-status-label"
                    style={{
                      fontFamily: type.fontFamily.sans,
                      fontSize: type.fontSize.sm,
                      fontWeight: blocked
                        ? type.fontWeight.semibold
                        : undefined,
                      fill: blocked
                        ? palette.statusBlocked
                        : palette.textSecondary,
                      pointerEvents: 'none',
                    }}
                  >
                    {status}
                  </text>
                  <text
                    x={-halfW + 14}
                    y={-halfH + 48}
                    style={{
                      fontFamily: type.fontFamily.sans,
                      fontSize: type.fontSize.md,
                      fontWeight: type.fontWeight.medium,
                      fill: palette.textPrimary,
                      pointerEvents: 'none',
                    }}
                  >
                    {truncate(node.data.title, TITLE_CHARS)}
                  </text>
                </>
              ) : null}
            </g>
          )
        })}
      </g>
    </svg>
  )
}
