/**
 * Which half of the split view a component renders in (Tempo-01
 * package 7b). The active half reads the live stores; the other half
 * reads its own saved state from this context instead, so the same
 * views render both. Outside a split, or in the active half, the
 * context holds `null` state and every hook here returns the live
 * value.
 */
import { createContext, useContext } from 'react'
import type { HalfState } from '@/store/split-view-store'

export interface HalfContextValue {
  /** The state of an inactive half; `null` in the active one. */
  state: HalfState | null
}

export const HalfContext = createContext<HalfContextValue>({ state: null })

/** The saved state of the inactive half around, or `null`. */
export function useInactiveHalf(): HalfState | null {
  return useContext(HalfContext).state
}
