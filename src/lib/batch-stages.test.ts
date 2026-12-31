import { beforeEach, describe, expect, it } from 'vitest'
import {
  BATCH_STAGE_WINDOW,
  batchStageStats,
  measureBatchStages,
  recordBatchStages,
  resetBatchStagesForTests,
  stagesOf,
} from './batch-stages'

const timing = {
  requestedAt: 1000,
  readStartedAt: 1010,
  readFinishedAt: 1410,
  sentAt: 1415,
}
const seen = { receivedAt: 1418, writtenAt: 1430, visibleAt: 1446 }

describe('batch stages', () => {
  beforeEach(() => resetBatchStagesForTests())

  it('splits one batch into its stages', () => {
    expect(stagesOf(timing, seen)).toEqual({
      queued: 10,
      read: 400,
      diff: 5,
      transit: 3,
      apply: 12,
      frame: 16,
      total: 446,
    })
  })

  it('never reports a negative stage when clocks disagree', () => {
    const sample = stagesOf(timing, { ...seen, receivedAt: 1400 })
    expect(sample.transit).toBe(0)
  })

  it('reports zeros for an empty window', () => {
    const stats = batchStageStats()
    expect(stats.count).toBe(0)
    expect(stats.p50Ms.total).toBe(0)
  })

  it('skips a batch without timing', () => {
    recordBatchStages(null, seen)
    recordBatchStages(undefined, seen)
    measureBatchStages(null, 1418)
    expect(batchStageStats().count).toBe(0)
  })

  it('keeps a bounded window and percentiles per stage', () => {
    for (let i = 1; i <= BATCH_STAGE_WINDOW + 50; i++) {
      recordBatchStages(
        { ...timing, readFinishedAt: timing.readStartedAt + i, sentAt: 2000 },
        { receivedAt: 2000, writtenAt: 2000, visibleAt: 2000 }
      )
    }
    const stats = batchStageStats()
    expect(stats.count).toBe(BATCH_STAGE_WINDOW)
    expect(stats.p50Ms.read).toBe(150)
    expect(stats.p95Ms.read).toBe(240)
    expect(stats.p50Ms.queued).toBe(10)
  })

  it('measures until the injected frame runs', () => {
    let t = 1430
    let pending: (() => void) | undefined
    measureBatchStages(
      timing,
      1418,
      () => t,
      cb => {
        pending = cb
      }
    )
    expect(batchStageStats().count).toBe(0)
    t = 1446
    pending?.()
    const stats = batchStageStats()
    expect(stats.count).toBe(1)
    expect(stats.p50Ms).toMatchObject({ apply: 12, frame: 16, total: 446 })
  })
})
