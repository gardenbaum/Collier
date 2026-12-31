/**
 * Web Worker for the dependency-graph layout: ELK runs here so a
 * large graph never blocks the UI thread (Collier wave «Mensch und
 * Agenten im Blick», package 3). One request at a time per view; the
 * view drops answers to superseded requests by their `id`.
 */
import type { Graph } from '@/lib/bindings'
import { computeLayout, prepareElk } from './depGraphElkLayout'

export interface LayoutRequest {
  id: number
  graph: Graph
}

// Load ELK first: it claims `self.onmessage` when it loads, so our
// handler must be installed after it (see `prepareElk`).
prepareElk()

self.onmessage = async (event: MessageEvent<LayoutRequest>) => {
  const { id, graph } = event.data
  try {
    self.postMessage({ id, layout: await computeLayout(graph) })
  } catch (error) {
    self.postMessage({ id, error: String(error) })
  }
}
