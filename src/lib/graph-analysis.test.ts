import { describe, expect, it } from 'vitest'
import type { Graph, GraphEdge, GraphNode } from '@/lib/bindings'
import { criticalPath, filterGraph, isBlockerEdge } from './graph-analysis'

const node = (id: string, status = 'open'): GraphNode => ({
  id,
  title: id,
  status,
  priority: 'P2',
  issueType: 'task',
})
// `source` depends on `target` (bd wire orientation).
const dep = (
  source: string,
  target: string,
  depType: GraphEdge['depType'] = 'blocks'
): GraphEdge => ({ source, target, depType })

describe('filterGraph', () => {
  const graph: Graph = {
    nodes: [node('a'), node('b'), node('c', 'closed'), node('d'), node('e')],
    edges: [
      dep('b', 'a'),
      dep('c', 'b'),
      dep('d', 'c'),
      dep('e', 'd', 'related'),
    ],
  }

  it('returns the graph unchanged without options', () => {
    expect(filterGraph(graph, { hideClosed: false, focus: null })).toEqual(
      graph
    )
  })

  it('hides closed issues and their edges', () => {
    const out = filterGraph(graph, { hideClosed: true, focus: null })
    expect(out.nodes.map(n => n.id)).toEqual(['a', 'b', 'd', 'e'])
    expect(out.edges).toEqual([dep('b', 'a'), dep('e', 'd', 'related')])
  })

  it('keeps the neighbourhood of the focused issue in both directions', () => {
    const one = filterGraph(graph, {
      hideClosed: false,
      focus: { id: 'c', depth: 1 },
    })
    expect(one.nodes.map(n => n.id)).toEqual(['b', 'c', 'd'])
    const two = filterGraph(graph, {
      hideClosed: false,
      focus: { id: 'c', depth: 2 },
    })
    expect(two.nodes.map(n => n.id)).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(
      filterGraph(graph, { hideClosed: true, focus: { id: 'c', depth: 1 } })
        .nodes
    ).toHaveLength(4)
  })
})

describe('criticalPath', () => {
  it('finds the longest chain of open blockers', () => {
    const graph: Graph = {
      nodes: ['a', 'b', 'c', 'd', 'x', 'y'].map(id => node(id)),
      edges: [
        dep('b', 'a'),
        dep('c', 'b', 'waits_for'),
        dep('d', 'c', 'conditional_blocks'),
        dep('y', 'x'),
        dep('d', 'x', 'parent_child'),
      ],
    }
    const path = criticalPath(graph)
    expect(path.ids).toEqual(['a', 'b', 'c', 'd'])
    expect([...path.edges]).toEqual(['a->b', 'b->c', 'c->d'])
  })

  it('ignores closed issues, self links and cycles', () => {
    const graph: Graph = {
      nodes: [
        node('a'),
        node('b', 'closed'),
        node('c'),
        node('p'),
        node('q'),
        node('r'),
      ],
      edges: [
        dep('b', 'a'),
        dep('c', 'b'),
        dep('a', 'a'),
        dep('q', 'p'),
        dep('p', 'q'),
        dep('r', 'q'),
        dep('r', 'ghost'),
      ],
    }
    expect(criticalPath(graph).ids).toEqual([])
  })

  it('breaks ties by the smaller starting id', () => {
    const graph: Graph = {
      nodes: ['m', 'n', 'a', 'b'].map(id => node(id)),
      edges: [dep('n', 'm'), dep('b', 'a')],
    }
    expect(criticalPath(graph).ids).toEqual(['a', 'b'])
  })

  it('classifies blocker edges', () => {
    expect(isBlockerEdge(dep('a', 'b', 'blocks'))).toBe(true)
    expect(isBlockerEdge(dep('a', 'b', 'related'))).toBe(false)
  })
})
