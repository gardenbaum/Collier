/**
 * When the hint about a large bd store was dismissed, per workspace:
 * the size it had then, in MB (localStorage `collier-store-hint`).
 * The hint returns once the store has grown by another
 * `STORE_HINT_MB`; cleaning the store up forgets the dismissal.
 */
import { create } from 'zustand'
import { devtools, persist } from 'zustand/middleware'

/**
 * From this size on Collier suggests a clean-up. Measured at 10,000
 * issues (bd 1.4.2, Collier-3jg.24): a store of 492 MB reads in
 * 942 ms, the same rows in 12 MB in 510 ms.
 */
export const STORE_HINT_MB = 300

interface StoreHintState {
  dismissedAtMb: Record<string, number>
  dismiss: (cwd: string, sizeMb: number) => void
  forget: (cwd: string) => void
}

export const useStoreHintStore = create<StoreHintState>()(
  devtools(
    persist(
      set => ({
        dismissedAtMb: {},
        dismiss: (cwd, sizeMb) =>
          set(
            state => ({
              dismissedAtMb: { ...state.dismissedAtMb, [cwd]: sizeMb },
            }),
            false,
            'dismiss'
          ),
        forget: cwd =>
          set(
            state => ({
              dismissedAtMb: Object.fromEntries(
                Object.entries(state.dismissedAtMb).filter(([k]) => k !== cwd)
              ),
            }),
            false,
            'forget'
          ),
      }),
      { name: 'collier-store-hint', version: 1 }
    ),
    { name: 'store-hint-store' }
  )
)
