/**
 * Guards against late answers (Collier wave «Mensch und Agenten im
 * Blick», package 5). Two edits of one issue in quick succession can
 * finish out of order: the first `bd update` answers after the
 * second edit has already patched the cache, and writing its older
 * result would undo the newer value on screen until the watcher
 * catches up. Each write therefore takes a sequence number per issue;
 * only the latest write applies its result. A result is also never
 * written over a cached row that bd stamped later (`updated_at`), e.g.
 * one the watcher delivered in the meantime.
 */
import type { Issue } from '@/lib/bindings'

const latest = new Map<string, number>()
let counter = 0

const keyOf = (cwd: string, id: string) => `${cwd}\u0000${id}`

/** Register a write to `id`; returns its sequence number. */
export function beginWrite(cwd: string, id: string): number {
  counter += 1
  latest.set(keyOf(cwd, id), counter)
  return counter
}

/** Whether `seq` is still the newest write to `id`. */
export function isLatestWrite(cwd: string, id: string, seq: number): boolean {
  return latest.get(keyOf(cwd, id)) === seq
}

/** `candidate` was written before `current` (by bd's `updated_at`). */
export function isOlderThan(candidate: Issue, current: Issue): boolean {
  const a = Date.parse(candidate.updated_at ?? '')
  const b = Date.parse(current.updated_at ?? '')
  return !Number.isNaN(a) && !Number.isNaN(b) && a < b
}
