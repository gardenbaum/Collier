/**
 * One shared minute clock for many subscribers (schedule badges in
 * every list row and board card). A single interval runs while at
 * least one component listens; each tick re-renders the listeners.
 */
import { useSyncExternalStore } from 'react'

const TICK_MS = 60_000

let now = Date.now()
let timer: ReturnType<typeof setInterval> | undefined
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (timer === undefined) {
    now = Date.now()
    timer = setInterval(() => {
      now = Date.now()
      for (const l of listeners) l()
    }, TICK_MS)
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && timer !== undefined) {
      clearInterval(timer)
      timer = undefined
    }
  }
}

const snapshot = () => now

/** Current time in ms, refreshed once a minute. */
export function useMinuteClock(): number {
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}
