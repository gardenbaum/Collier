/**
 * Tests for `depGraphLayout` — pure layout + classification math
 * that drives `DepGraphView`.
 *
 * Why these tests live separately from `DepGraphView.test.tsx`:
 * the layout module has zero React / DOM dependencies, so the
 * assertions don't need a render harness, mocks, or jsdom. Pure
 * function in, pure shape out — the cheapest possible test.
 *
 * Coverage:
 *   - `isBlockedNode` flags status=blocked
 *   - `edgeKind` classifies every DependencyType variant
 *   - `clampZoom` respects ZOOM_MIN / ZOOM_MAX
 *   - `zoomAroundPoint` keeps the cursor-pinned point stable
 *   - `panByDrag` / `viewBoxFor` follow the viewBox convention
 *   - `centreOnLayout` computes a pan that puts the layout box
 *     roughly in the middle of the viewport
 */
import { describe, it, expect } from 'vitest'
import type { GraphNode } from '@/lib/bindings'
import {
  centreOnLayout,
  clampZoom,
  edgeKind,
  FIT_ZOOM_MAX,
  isBlockedNode,
  panByDrag,
  viewBoxFor,
  ZOOM_MAX,
  ZOOM_MIN,
  zoomAroundPoint,
} from './depGraphLayout'

function makeNode(overrides: Partial<GraphNode> = {}): GraphNode {
  return {
    id: 'n',
    title: 'T',
    status: 'open',
    priority: 'P2',
    issueType: 'task',
    ...overrides,
  }
}

describe('isBlockedNode', () => {
  it('returns true for status=blocked', () => {
    expect(isBlockedNode(makeNode({ status: 'blocked' }))).toBe(true)
  })

  it('returns false for every other status', () => {
    for (const status of [
      'open',
      'in_progress',
      'closed',
      'deferred',
    ] as const) {
      expect(isBlockedNode(makeNode({ status }))).toBe(false)
    }
  })
})

describe('edgeKind', () => {
  it('classifies blocks / conditional_blocks / waits_for as "blocker"', () => {
    expect(edgeKind('blocks')).toBe('blocker')
    expect(edgeKind('conditional_blocks')).toBe('blocker')
    expect(edgeKind('waits_for')).toBe('blocker')
  })

  it('classifies parent_child as "parent"', () => {
    expect(edgeKind('parent_child')).toBe('parent')
  })

  it('classifies the informational kinds as "related"', () => {
    expect(edgeKind('related')).toBe('related')
    expect(edgeKind('tracks')).toBe('related')
    expect(edgeKind('discovered_from')).toBe('related')
    expect(edgeKind('caused_by')).toBe('related')
    expect(edgeKind('validates')).toBe('related')
    expect(edgeKind('supersedes')).toBe('related')
  })
})

describe('clampZoom', () => {
  it('clamps below ZOOM_MIN', () => {
    expect(clampZoom(0)).toBe(ZOOM_MIN)
    expect(clampZoom(-5)).toBe(ZOOM_MIN)
    expect(clampZoom(ZOOM_MIN / 2)).toBe(ZOOM_MIN)
  })

  it('clamps above ZOOM_MAX', () => {
    expect(clampZoom(99)).toBe(ZOOM_MAX)
    expect(clampZoom(ZOOM_MAX * 2)).toBe(ZOOM_MAX)
  })

  it('returns the input unchanged when in range', () => {
    expect(clampZoom(1)).toBe(1)
    expect(clampZoom(0.5)).toBe(0.5)
    expect(clampZoom(2)).toBe(2)
  })

  it('returns 1 for NaN so a bad input cannot poison the state', () => {
    expect(clampZoom(Number.NaN)).toBe(1)
  })
})

describe('zoomAroundPoint', () => {
  it('keeps the cursor-pinned layout point stable after a zoom in', () => {
    const before = { panX: 0, panY: 0, zoom: 1 }
    const cursor = { x: 200, y: 100 }
    // Zoom in by 10%. pan is the viewBox origin in layout units, so
    // the layout point under the cursor is pan + cursor / zoom; it
    // must stay under the cursor after the zoom.
    const after = zoomAroundPoint(before, cursor, 1.1)
    const layoutXBefore = before.panX + cursor.x / before.zoom
    const layoutYBefore = before.panY + cursor.y / before.zoom
    const layoutXAfter = after.panX + cursor.x / after.zoom
    const layoutYAfter = after.panY + cursor.y / after.zoom
    expect(layoutXAfter).toBeCloseTo(layoutXBefore, 6)
    expect(layoutYAfter).toBeCloseTo(layoutYBefore, 6)
  })

  it('keeps the cursor-pinned layout point stable after a zoom out', () => {
    const before = { panX: 100, panY: 50, zoom: 2 }
    const cursor = { x: 400, y: 300 }
    const after = zoomAroundPoint(before, cursor, 1 / 1.2)
    const layoutXBefore = before.panX + cursor.x / before.zoom
    const layoutYBefore = before.panY + cursor.y / before.zoom
    const layoutXAfter = after.panX + cursor.x / after.zoom
    const layoutYAfter = after.panY + cursor.y / after.zoom
    expect(layoutXAfter).toBeCloseTo(layoutXBefore, 6)
    expect(layoutYAfter).toBeCloseTo(layoutYBefore, 6)
  })

  it('returns the input unchanged when the zoom delta would breach a clamp', () => {
    const before = { panX: 10, panY: 20, zoom: ZOOM_MAX }
    const cursor = { x: 0, y: 0 }
    // Try to zoom in past ZOOM_MAX — must return current state.
    const after = zoomAroundPoint(before, cursor, 2)
    expect(after).toBe(before)
  })
})

describe('panByDrag', () => {
  it('moves the content with the pointer, scaled by the zoom', () => {
    // Dragging right by 100 px at zoom 2 shows 50 layout units
    // further left: the viewBox origin moves left by 50.
    expect(panByDrag({ panX: 10, panY: 20 }, { dx: 100, dy: -40 }, 2)).toEqual({
      panX: -40,
      panY: 40,
    })
  })
})

describe('viewBoxFor', () => {
  it('sizes the viewBox from the viewport, so one unit is zoom pixels', () => {
    expect(
      viewBoxFor({ panX: 5, panY: 6, zoom: 0.5 }, { width: 800, height: 600 })
    ).toBe('5 6 1600 1200')
  })
})

describe('centreOnLayout', () => {
  it('fits the layout into the viewport and centres it', () => {
    const layout = {
      nodes: [],
      edges: [],
      width: 1000,
      height: 500,
    }
    const viewport = { width: 1200, height: 800 }
    const result = centreOnLayout(layout, viewport)
    // Fit-zoom = min(1200/1000, 800/500) * 0.96 = 1.2 * 0.96 = 1.152
    // (clamped to ZOOM_MAX=3, well within range). The layout is
    // smaller than the viewport so the zoom is > 1 (zooming in).
    expect(result.zoom).toBeCloseTo(1.152)
    // visibleW = 1200 / 1.152 ≈ 1041.67, panX = (1000 - 1041.67) / 2 ≈ -20.83
    expect(result.panX).toBeCloseTo(-20.83)
    // visibleH = 800 / 1.152 ≈ 694.44, panY = (500 - 694.44) / 2 ≈ -97.22
    expect(result.panY).toBeCloseTo(-97.22)
  })

  it('zooms out (zoom < 1) when the layout is wider/taller than the viewport', () => {
    // Realistic fixture: very wide + short graph (the 25-issue
    // fixture produces roughly 3848x240 layout coordinates).
    const layout = { nodes: [], edges: [], width: 3848, height: 240 }
    const viewport = { width: 1200, height: 800 }
    const result = centreOnLayout(layout, viewport)
    // fitZoom = min(1200/3848, 800/240) * 0.96 ≈ 0.2994
    expect(result.zoom).toBeCloseTo(0.2994, 3)
    // visibleW = 1200 / 0.2994 ≈ 4008.33, panX = (3848 - 4008.33) / 2 ≈ -80.17
    expect(result.panX).toBeCloseTo(-80.17, 1)
    // visibleH = 800 / 0.2994 ≈ 2672.22, panY = (240 - 2672.22) / 2 ≈ -1216.11
    expect(result.panY).toBeCloseTo(-1216.11, 1)
  })

  it('does not blow a tiny graph up beyond FIT_ZOOM_MAX', () => {
    const layout = { nodes: [], edges: [], width: 268, height: 108 }
    const result = centreOnLayout(layout, { width: 1100, height: 700 })
    expect(result.zoom).toBe(FIT_ZOOM_MAX)
    expect(result.panX).toBeCloseTo((268 - 1100 / FIT_ZOOM_MAX) / 2)
  })

  it('returns the origin for a zero-sized layout (no centering move)', () => {
    const result = centreOnLayout(
      { nodes: [], edges: [], width: 0, height: 0 },
      { width: 800, height: 600 }
    )
    expect(result).toEqual({ panX: 0, panY: 0, zoom: 1 })
  })

  it('returns the origin when the viewport is zero-sized', () => {
    // Defensive: ResizeObserver fires synchronously on mount with
    // the container's clientWidth/clientHeight, but the first
    // layoutEffect could see 0x0 if the parent collapses. The
    // helper returns a no-op pan/zoom in that case.
    const result = centreOnLayout(
      { nodes: [], edges: [], width: 1000, height: 500 },
      { width: 0, height: 0 }
    )
    expect(result).toEqual({ panX: 0, panY: 0, zoom: 1 })
  })

  it('clamps the fit zoom to ZOOM_MIN for huge layouts', () => {
    // Single-line 1000-issue workspace: layout is 200_000 x 56.
    // Raw fit zoom would be ~0.006, well below ZOOM_MIN=0.2 — the
    // clamp keeps click targets at a usable size.
    const layout = { nodes: [], edges: [], width: 200_000, height: 56 }
    const viewport = { width: 1200, height: 800 }
    const result = centreOnLayout(layout, viewport)
    expect(result.zoom).toBe(ZOOM_MIN)
    // Too wide even at ZOOM_MIN: start at the left edge instead of
    // cropping both ends; the axis that fits stays centred.
    expect(result.panX).toBe(0)
    expect(result.panY).toBeCloseTo((56 - 800 / ZOOM_MIN) / 2)
  })

  it('starts a too-tall layout at its top edge', () => {
    const layout = { nodes: [], edges: [], width: 100, height: 50_000 }
    const result = centreOnLayout(layout, { width: 1200, height: 800 })
    expect(result.zoom).toBe(ZOOM_MIN)
    expect(result.panY).toBe(0)
    expect(result.panX).toBeCloseTo((100 - 1200 / ZOOM_MIN) / 2)
  })
})
