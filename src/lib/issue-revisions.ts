/**
 * Coordinates edits with the watcher (Collier wave «Mensch und Agenten
 * im Blick», package 5; Collier-Native-01 B05).
 *
 * Two edits of one issue in quick succession can finish out of order:
 * the first `bd update` answers after the second edit has already
 * patched the cache, and writing its older result would undo the
 * newer value on screen. Each write therefore takes a sequence number
 * per issue; only the latest write applies its result.
 *
 * A watcher batch can also overtake an edit: its read may have started
 * before the edit committed, and its row would undo the optimistic
 * value. While an issue has a write in flight, the watcher's rows for
 * it are therefore held back (`deferRow`). When the last write to it
 * settles, the caller asks Rust for a read that starts after the
 * commit (`watcherConfirm`) and takes that row: a confirmed read, not
 * a timestamp, decides. Equal `updated_at` values can't order two
 * writes, so they are never compared. Deletions are never held back:
 * a deleted issue stays deleted.
 */

interface WriteState {
  /** Sequence number of the newest write. */
  latest: number
  /** Writes started and not settled. */
  inFlight: number
  /** A watcher row arrived while a write was in flight. */
  deferred: boolean
  /** The watcher reported the issue deleted. */
  deleted: boolean
}

const writes = new Map<string, WriteState>()
let counter = 0

const keyOf = (cwd: string, id: string) => `${cwd}\u0000${id}`

/** Register a write to `id`; returns its sequence number. */
export function beginWrite(cwd: string, id: string): number {
  counter += 1
  const key = keyOf(cwd, id)
  const state = writes.get(key) ?? {
    latest: 0,
    inFlight: 0,
    deferred: false,
    deleted: false,
  }
  writes.set(key, { ...state, latest: counter, inFlight: state.inFlight + 1 })
  return counter
}

/** Whether `seq` is still the newest write to `id`. */
export function isLatestWrite(cwd: string, id: string, seq: number): boolean {
  return writes.get(keyOf(cwd, id))?.latest === seq
}

/** Whether `id` has a write in flight. */
export function hasWriteInFlight(cwd: string, id: string): boolean {
  return (writes.get(keyOf(cwd, id))?.inFlight ?? 0) > 0
}

/** The watcher sent a row for `id` while a write was in flight. */
export function deferRow(cwd: string, id: string): void {
  const state = writes.get(keyOf(cwd, id))
  if (state !== undefined) state.deferred = true
}

/** The watcher reported `id` deleted. */
export function markDeleted(cwd: string, id: string): void {
  const state = writes.get(keyOf(cwd, id))
  if (state !== undefined) state.deleted = true
}

/** Whether the watcher reported `id` deleted during a write. */
export function wasDeleted(cwd: string, id: string): boolean {
  return writes.get(keyOf(cwd, id))?.deleted ?? false
}

/**
 * A write to `id` settled. Returns true when it was the last one in
 * flight and the issue needs a confirmed read: a watcher row was held
 * back, or `unclear` (the write's outcome is unknown, e.g. a timeout).
 */
export function endWrite(cwd: string, id: string, unclear: boolean): boolean {
  const key = keyOf(cwd, id)
  const state = writes.get(key)
  if (state === undefined) return unclear
  state.inFlight = Math.max(0, state.inFlight - 1)
  state.deferred ||= unclear
  if (state.inFlight > 0) return false
  const confirm = state.deferred && !state.deleted
  writes.delete(key)
  return confirm
}

/** Issues with tracked write state; 0 once every write settled
 *  (Native-01 D03: no unbounded growth of revision keys). */
export function trackedWrites(): number {
  return writes.size
}

/** @internal Test helper: forget every write. */
export function resetWritesForTests(): void {
  writes.clear()
  counter = 0
}
