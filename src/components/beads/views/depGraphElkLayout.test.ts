/**
 * Tests for `depGraphElkLayout` — the ELK layout of the dependency
 * graph (runs for real; elkjs needs no DOM).
 */
import { describe, it, expect } from 'vitest'
import type { DependencyType, Graph, GraphNode } from '@/lib/bindings'
import { computeLayout } from './depGraphElkLayout'
import { NODE_HEIGHT, NODE_WIDTH } from './depGraphLayout'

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

function makeGraph(
  nodes: GraphNode[],
  edges: {
    source: string
    target: string
    depType: DependencyType
  }[]
): Graph {
  return {
    nodes,
    edges: edges.map(e => ({ ...e })),
  }
}

describe('computeLayout', () => {
  it('packs unconnected issues into a block instead of one long row', async () => {
    // dagre put every component side by side: 40 lone issues came
    // out ~40 cards wide. ELK packs them towards ASPECT_RATIO.
    const graph = makeGraph(
      Array.from({ length: 40 }, (_, i) => makeNode({ id: `n${i}` })),
      []
    )
    const layout = await computeLayout(graph)
    expect(layout.width / layout.height).toBeLessThan(4)
    expect(layout.width / layout.height).toBeGreaterThan(0.5)
    const spots = new Set(layout.nodes.map(n => `${n.x}:${n.y}`))
    expect(spots.size).toBe(40)
  })

  it('keeps every node inside the reported bounds', async () => {
    const graph = makeGraph(
      [makeNode({ id: 'a' }), makeNode({ id: 'b' }), makeNode({ id: 'c' })],
      [
        { source: 'b', target: 'a', depType: 'blocks' },
        { source: 'c', target: 'a', depType: 'related' },
      ]
    )
    const layout = await computeLayout(graph)
    for (const node of layout.nodes) {
      expect(node.x - NODE_WIDTH / 2).toBeGreaterThanOrEqual(0)
      expect(node.y - NODE_HEIGHT / 2).toBeGreaterThanOrEqual(0)
      expect(node.x + NODE_WIDTH / 2).toBeLessThanOrEqual(layout.width)
      expect(node.y + NODE_HEIGHT / 2).toBeLessThanOrEqual(layout.height)
    }
  })

  it('assigns x/y to every input node', async () => {
    const graph = makeGraph(
      [makeNode({ id: 'a' }), makeNode({ id: 'b' }), makeNode({ id: 'c' })],
      []
    )
    const layout = await computeLayout(graph)
    expect(layout.nodes.length).toBe(3)
    for (const node of layout.nodes) {
      expect(typeof node.x).toBe('number')
      expect(typeof node.y).toBe('number')
    }
  })

  it('returns a polyline per edge between known nodes', async () => {
    const graph = makeGraph(
      [makeNode({ id: 'a' }), makeNode({ id: 'b' })],
      [{ source: 'a', target: 'b', depType: 'blocks' }]
    )
    const layout = await computeLayout(graph)
    expect(layout.edges.length).toBe(1)
    expect(layout.edges[0]?.points.length).toBeGreaterThanOrEqual(2)
  })

  it('drops edges whose target is not in the node set', async () => {
    const graph = makeGraph(
      [makeNode({ id: 'a' })],
      [
        { source: 'a', target: 'ghost', depType: 'blocks' },
        { source: 'ghost2', target: 'a', depType: 'related' },
      ]
    )
    const layout = await computeLayout(graph)
    // Both edges are filtered (source or target missing).
    expect(layout.edges).toEqual([])
  })

  it('handles an empty graph without throwing', async () => {
    const layout = await computeLayout({ nodes: [], edges: [] })
    expect(layout.nodes).toEqual([])
    expect(layout.edges).toEqual([])
    expect(layout.width).toBe(0)
    expect(layout.height).toBe(0)
  })

  it('lays out parent-child edges so the parent epic sits above the child (TB direction)', async () => {
    // Three levels: parent → child → grandchild. The Rust edge
    // is `(child → parent)` per bd's "child depends on parent"
    // semantics; computeLayout reverses it before ELK so the
    // parent lands upstream in TB (parent y < child y).
    const graph = makeGraph(
      [makeNode({ id: 'p' }), makeNode({ id: 'c' }), makeNode({ id: 'g' })],
      [
        { source: 'c', target: 'p', depType: 'parent_child' },
        { source: 'g', target: 'c', depType: 'parent_child' },
      ]
    )
    const layout = await computeLayout(graph)
    const byId = new Map(layout.nodes.map(n => [n.id, n]))
    const py = byId.get('p')?.y ?? Number.NaN
    const cy = byId.get('c')?.y ?? Number.NaN
    const gy = byId.get('g')?.y ?? Number.NaN
    // Parent sits above child which sits above grandchild.
    expect(py).toBeLessThan(cy)
    expect(cy).toBeLessThan(gy)
    // The LaidOutEdge reports the swapped direction (blocker →
    // dependent) so the SVG arrow tail/head line up with the
    // "X blocks Y" mental model.
    const pcEdge = layout.edges.find(e => e.depType === 'parent_child')
    expect(pcEdge?.source).toBe('p')
    expect(pcEdge?.target).toBe('c')
  })

  it('is deterministic: same input yields the same coordinates', async () => {
    const graph = makeGraph(
      [makeNode({ id: 'a' }), makeNode({ id: 'b' }), makeNode({ id: 'c' })],
      [
        { source: 'b', target: 'a', depType: 'blocks' },
        { source: 'c', target: 'b', depType: 'blocks' },
      ]
    )
    const first = await computeLayout(graph)
    const second = await computeLayout(graph)
    expect(second.nodes.map(n => ({ id: n.id, x: n.x, y: n.y }))).toEqual(
      first.nodes.map(n => ({ id: n.id, x: n.x, y: n.y }))
    )
  })
})
