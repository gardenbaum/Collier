/**
 * Helpers for the cost tests (filter parity, performance targets):
 * a deterministic generated workspace and percentiles of timed runs.
 */
import type { IssueRow } from '@/lib/tauri-bindings'

/** Deterministic workspace of `count` generated list rows. */
export function generatedRows(count: number): IssueRow[] {
  let seed = 42
  const next = (n: number) => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648
    return seed % n
  }
  const statuses = ['open', 'in_progress', 'blocked', 'closed', 'review']
  const types = ['bug', 'feature', 'task', 'epic', 'chore']
  const labels = ['ui', 'infra', 'docs', 'urgent', 'backend', 'perf']
  const people = [null, 'ada', 'bob', 'cleo', 'dan']
  return Array.from({ length: count }, (_, i) => ({
    id: `w-${i}`,
    title: `Issue ${i}`,
    status: statuses[next(5)] ?? 'open',
    priority: next(5) as IssueRow['priority'],
    issue_type: types[next(5)] as IssueRow['issue_type'],
    created_at: '2026-12-01T00:00:00Z',
    assignee: people[next(5)],
    labels: Array.from({ length: next(3) }, () => ({
      name: labels[next(6)] ?? 'ui',
      color: null,
    })),
    dependency_count: 0,
    dependent_count: 0,
    comment_count: 0,
  }))
}

/** The value at `pct` percent of an ascending list (nearest rank). */
export function percentile(sorted: readonly number[], pct: number): number {
  const at = Math.min(
    sorted.length - 1,
    Math.ceil((pct / 100) * sorted.length) - 1
  )
  return sorted[Math.max(0, at)] ?? 0
}

export interface Timing {
  p50: number
  p95: number
}

/** Runs `step` `rounds` times after `warmup` untimed runs. */
export function timed(
  step: (round: number) => void,
  rounds: number,
  warmup = 5
): Timing {
  for (let round = 0; round < warmup; round++) step(round)
  const samples: number[] = []
  for (let round = 0; round < rounds; round++) {
    const started = performance.now()
    step(round)
    samples.push(performance.now() - started)
  }
  samples.sort((a, b) => a - b)
  return { p50: percentile(samples, 50), p95: percentile(samples, 95) }
}
