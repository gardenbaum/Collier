import type { AppPreferences } from '@/lib/tauri-bindings'
import { logger } from '@/lib/logger'
import { usePreferences, useSavePreferences } from '@/services/preferences'

/**
 * Save one change to the loaded preferences. Does nothing before they
 * load; a failure is logged (useSavePreferences already toasts it).
 */
export function useSavePatch() {
  const { data: preferences } = usePreferences()
  const savePreferences = useSavePreferences()
  return async (patch: Partial<AppPreferences>, what: string) => {
    if (!preferences) return
    try {
      await savePreferences.mutateAsync({ ...preferences, ...patch })
    } catch (error) {
      logger.error(`Failed to save ${what}`, { error })
    }
  }
}
