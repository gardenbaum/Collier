/**
 * useGraphLayout — the ELK layout of a graph, computed in a Web
 * Worker (`depGraphLayout.worker.ts`) so large graphs don't freeze
 * the UI. ELK lives only in the worker chunk: the main bundle never
 * loads it. Where no Worker exists (the jsdom test environment) the
 * layout is computed on the main thread instead; that branch is
 * compiled out of production builds. A worker failure there shows as
 * an error. While a new layout is on its way the previous one stays
 * on screen.
 */
import { useEffect, useRef, useState } from 'react'
import type { Graph } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import type { LaidOutGraph } from './depGraphLayout'

interface LayoutAnswer {
  id: number
  layout?: LaidOutGraph
  error?: string
}

const canUseWorker = () => typeof Worker !== 'undefined'
const IS_TEST = import.meta.env.MODE === 'test'

export interface GraphLayoutState {
  layout: LaidOutGraph | null
  /** A newer layout is being computed. */
  pending: boolean
  /** The layout could not be computed. */
  failed: boolean
}

export function useGraphLayout(graph: Graph | null): GraphLayoutState {
  const [workerFailed, setWorkerFailed] = useState(!canUseWorker())
  const [answer, setAnswer] = useState<{
    graph: Graph
    layout: LaidOutGraph
  } | null>(null)
  const workerRef = useRef<Worker | null>(null)
  const requestRef = useRef(0)
  const graphsRef = useRef(new Map<number, Graph>())

  const [fallback, setFallback] = useState<{
    graph: Graph
    layout: LaidOutGraph
  } | null>(null)

  // Main-thread fallback, test builds only: `IS_TEST` is a build-time
  // constant, so production drops this branch and ELK with it.
  useEffect(() => {
    if (!IS_TEST || !workerFailed || graph === null) return undefined
    let live = true
    void import('./depGraphElkLayout')
      .then(({ computeLayout }) => computeLayout(graph))
      .then(layout => {
        if (live) setFallback({ graph, layout })
      })
    return () => {
      live = false
    }
  }, [workerFailed, graph])

  useEffect(() => {
    if (workerFailed) return undefined
    const worker = new Worker(
      new URL('./depGraphLayout.worker.ts', import.meta.url),
      { type: 'module' }
    )
    workerRef.current = worker
    const pendingGraphs = graphsRef.current
    worker.onmessage = (event: MessageEvent<LayoutAnswer>) => {
      const { id, layout, error } = event.data
      const requested = pendingGraphs.get(id)
      pendingGraphs.delete(id)
      if (id !== requestRef.current || requested === undefined) return
      if (layout === undefined) {
        logger.warn('graph layout worker failed', { error })
        setWorkerFailed(true)
        return
      }
      setAnswer({ graph: requested, layout })
    }
    worker.onerror = event => {
      logger.warn('graph layout worker crashed', { error: event.message })
      setWorkerFailed(true)
    }
    return () => {
      worker.terminate()
      workerRef.current = null
      pendingGraphs.clear()
    }
  }, [workerFailed])

  useEffect(() => {
    const worker = workerRef.current
    if (workerFailed || worker === null || graph === null) return
    requestRef.current += 1
    graphsRef.current.set(requestRef.current, graph)
    worker.postMessage({ id: requestRef.current, graph })
  }, [graph, workerFailed])

  if (graph === null) return { layout: null, pending: false, failed: false }
  const current = workerFailed ? fallback : answer
  return {
    layout: current?.layout ?? null,
    pending: current?.graph !== graph,
    failed: workerFailed && !IS_TEST,
  }
}
