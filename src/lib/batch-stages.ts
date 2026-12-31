/**
 * Where the time of one watcher batch went, from the signal in Rust
 * to the frame that shows its rows (Native-02 I1).
 *
 * Rust stamps four stages on the batch (`BatchTiming`: read asked
 * for, bd started, bd answered, batch sent). The frontend adds three:
 * received, written to the caches, on screen. All are wall-clock
 * milliseconds, so the stages of both sides line up. Kept in memory,
 * bounded, numbers only.
 */
import type { BatchTiming } from '@/lib/bindings'
import { nearestRank } from '@/lib/visible-latency'

export const BATCH_STAGE_WINDOW = 200

/** The stages, in the order they happen. */
export const BATCH_STAGES = [
  'queued',
  'read',
  'diff',
  'transit',
  'apply',
  'frame',
  'total',
] as const

export type BatchStage = (typeof BATCH_STAGES)[number]

/** Milliseconds per stage of one batch. */
export type BatchStageSample = Record<BatchStage, number>

/** What the frontend saw of one batch (ms since the Unix epoch). */
export interface FrontendStages {
  receivedAt: number
  writtenAt: number
  visibleAt: number
}

const samples: BatchStageSample[] = []

const span = (from: number, to: number): number => Math.max(0, to - from)

/** The stage durations of one batch. */
export function stagesOf(
  timing: BatchTiming,
  seen: FrontendStages
): BatchStageSample {
  return {
    queued: span(timing.requestedAt, timing.readStartedAt),
    read: span(timing.readStartedAt, timing.readFinishedAt),
    diff: span(timing.readFinishedAt, timing.sentAt),
    transit: span(timing.sentAt, seen.receivedAt),
    apply: span(seen.receivedAt, seen.writtenAt),
    frame: span(seen.writtenAt, seen.visibleAt),
    total: span(timing.requestedAt, seen.visibleAt),
  }
}

/** Record one batch; a batch without timing (a resync) is skipped. */
export function recordBatchStages(
  timing: BatchTiming | null | undefined,
  seen: FrontendStages
): void {
  if (timing === null || timing === undefined) return
  if (samples.length === BATCH_STAGE_WINDOW) samples.shift()
  samples.push(stagesOf(timing, seen))
}

/**
 * Record a batch once the frame after its cache write ran. `now` and
 * `frame` are injectable for tests.
 */
export function measureBatchStages(
  timing: BatchTiming | null | undefined,
  receivedAt: number,
  now: () => number = () => Date.now(),
  frame: (cb: () => void) => void = cb => requestAnimationFrame(() => cb())
): void {
  if (timing === null || timing === undefined) return
  const writtenAt = now()
  frame(() =>
    recordBatchStages(timing, { receivedAt, writtenAt, visibleAt: now() })
  )
}

export interface BatchStageStats {
  count: number
  p50Ms: BatchStageSample
  p95Ms: BatchStageSample
}

export function batchStageStats(): BatchStageStats {
  const at = (pct: number): BatchStageSample => {
    const out = {} as BatchStageSample
    for (const stage of BATCH_STAGES) {
      const sorted = samples.map(sample => sample[stage]).sort((a, b) => a - b)
      out[stage] = Math.round(nearestRank(sorted, pct))
    }
    return out
  }
  return { count: samples.length, p50Ms: at(50), p95Ms: at(95) }
}

/**
 * Test-only reset.
 *
 * @internal
 */
export function resetBatchStagesForTests(): void {
  samples.length = 0
}
