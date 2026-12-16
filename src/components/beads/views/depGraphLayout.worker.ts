/**
 * Web Worker for the dependency-graph layout: dagre runs here so a
 * large graph never blocks the UI thread (Collier wave «Mensch und
 * Agenten im Blick», package 3). One request at a time per view; the
 * view drops answers to superseded requests by their `id`.
 */
import type { Graph } from '@/lib/bindings'
import { computeLayout } from './depGraphLayout'

export interface LayoutRequest {
  id: number
  graph: Graph
}

self.onmessage = (event: MessageEvent<LayoutRequest>) => {
  const { id, graph } = event.data
  try {
    self.postMessage({ id, layout: computeLayout(graph) })
  } catch (error) {
    self.postMessage({ id, error: String(error) })
  }
}
