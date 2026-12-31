import { describe, expect, it } from 'vitest'
import type { Graph, GraphEdge, GraphNode } from '@/lib/bindings'
import { filterGraph, visibleCriticalPath } from './graph-analysis'

const node = (id: string, status = 'open'): GraphNode => ({
  id,
  title: id,
  status,
  priority: 2,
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

  it('hides epic links and, on request, issues left without a link', () => {
    const withEpic: Graph = {
      nodes: [node('epic'), node('a'), node('b'), node('lone')],
      edges: [dep('epic', 'a', 'parent_child'), dep('a', 'b')],
    }
    const noEpic = filterGraph(withEpic, {
      hideClosed: false,
      hideParentLinks: true,
      focus: null,
    })
    expect(noEpic.edges).toEqual([dep('a', 'b')])
    expect(noEpic.nodes.map(n => n.id)).toEqual(['epic', 'a', 'b', 'lone'])
    const linked = filterGraph(withEpic, {
      hideClosed: false,
      hideParentLinks: true,
      onlyConnected: true,
      focus: null,
    })
    expect(linked.nodes.map(n => n.id)).toEqual(['a', 'b'])
    const focusedLone = filterGraph(withEpic, {
      hideClosed: false,
      onlyConnected: true,
      focus: { id: 'lone', depth: 1 },
    })
    expect(focusedLone.nodes.map(n => n.id)).toEqual(['lone'])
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

describe('visibleCriticalPath', () => {
  const graph: Graph = {
    nodes: ['a', 'b', 'c', 'd'].map(id => node(id)),
    edges: [dep('b', 'a'), dep('c', 'b'), dep('d', 'c')],
  }

  it('shows the whole path when every issue is visible', () => {
    const path = visibleCriticalPath(['a', 'b', 'c', 'd'], graph)
    expect(path.ids).toEqual(['a', 'b', 'c', 'd'])
    expect([...path.edges]).toEqual(['a->b', 'b->c', 'c->d'])
  })

  it('keeps only the visible part of the path', () => {
    const visible: Graph = {
      nodes: graph.nodes.filter(n => n.id !== 'c'),
      edges: [dep('b', 'a')],
    }
    const path = visibleCriticalPath(['a', 'b', 'c', 'd'], visible)
    expect(path.ids).toEqual(['a', 'b', 'd'])
    expect([...path.edges]).toEqual(['a->b'])
  })

  it('is empty without a path', () => {
    expect(visibleCriticalPath([], graph).ids).toEqual([])
  })
})
