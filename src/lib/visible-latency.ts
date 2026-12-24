/**
 * Time from a watcher batch reaching the frontend to the next frame
 * after its rows were patched into the cached lists (Native-01 A05,
 * Collier-yhg). Since Epic B the batch carries the rows, so the lists
 * need no refetch and this frame shows them. Dependent views (detail,
 * comments, gates) refetch later and are not part of this number.
 * Rust measures read and diff cost; this is the part only the UI can
 * see. Kept in memory, bounded, numbers only.
 */

export const VISIBLE_LATENCY_WINDOW = 200

const samples: number[] = []

/** Record one event-to-frame duration in milliseconds. */
export function recordVisibleLatency(ms: number): void {
  if (!Number.isFinite(ms) || ms < 0) return
  if (samples.length === VISIBLE_LATENCY_WINDOW) samples.shift()
  samples.push(ms)
}

/**
 * Measure until the frame after the caller's cache update, from
 * `started` (when the batch arrived; default: now). Call it once the
 * cache holds the batch, so the frame measured is one that can show
 * it. `now` and `frame` are injectable for tests.
 */
export function measureUntilVisible(
  now: () => number = () => performance.now(),
  frame: (cb: () => void) => void = cb => requestAnimationFrame(() => cb()),
  started: number = now()
): void {
  frame(() => recordVisibleLatency(now() - started))
}

/** The nearest-rank percentile `pct` of ascending `sorted`; 0 if empty. */
export function nearestRank(sorted: readonly number[], pct: number): number {
  if (sorted.length === 0) return 0
  const rank = Math.max(1, Math.ceil((sorted.length * pct) / 100))
  return sorted[Math.min(rank, sorted.length) - 1] ?? 0
}

export interface VisibleLatencyStats {
  count: number
  p50Ms: number
  p95Ms: number
}

export function visibleLatencyStats(): VisibleLatencyStats {
  const sorted = [...samples].sort((a, b) => a - b)
  return {
    count: sorted.length,
    p50Ms: Math.round(nearestRank(sorted, 50)),
    p95Ms: Math.round(nearestRank(sorted, 95)),
  }
}

/**
 * Test-only reset.
 *
 * @internal
 */
export function resetVisibleLatencyForTests(): void {
  samples.length = 0
}
