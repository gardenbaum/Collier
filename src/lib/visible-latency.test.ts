import { describe, it, expect, beforeEach } from 'vitest'
import {
  measureUntilVisible,
  recordVisibleLatency,
  resetVisibleLatencyForTests,
  visibleLatencyStats,
  VISIBLE_LATENCY_WINDOW,
} from './visible-latency'

describe('visible latency', () => {
  beforeEach(() => resetVisibleLatencyForTests())

  it('reports zeros for an empty sample', () => {
    expect(visibleLatencyStats()).toEqual({ count: 0, p50Ms: 0, p95Ms: 0 })
  })

  it('keeps a bounded window and nearest-rank percentiles', () => {
    for (let i = 1; i <= VISIBLE_LATENCY_WINDOW + 50; i++)
      recordVisibleLatency(i)
    recordVisibleLatency(-1)
    recordVisibleLatency(Number.NaN)
    const stats = visibleLatencyStats()
    expect(stats.count).toBe(VISIBLE_LATENCY_WINDOW)
    expect(stats.p50Ms).toBe(150)
    expect(stats.p95Ms).toBe(240)
  })

  it('measures until the injected frame runs', () => {
    let t = 100
    let pending: (() => void) | undefined
    measureUntilVisible(
      () => t,
      cb => {
        pending = cb
      }
    )
    t = 116
    pending?.()
    expect(visibleLatencyStats().p50Ms).toBe(16)
  })
})
