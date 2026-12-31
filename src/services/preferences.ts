import {
  type QueryClient,
  useQuery,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query'
import { listen } from '@tauri-apps/api/event'
import { toast } from 'sonner'
import i18n from '@/i18n/config'
import { formatError } from '@/lib/error-format'
import { logger } from '@/lib/logger'
import {
  commands,
  type AppPreferences,
  type RuleSettings,
} from '@/lib/tauri-bindings'

// Query keys for preferences
export const preferencesQueryKeys = {
  all: ['preferences'] as const,
  preferences: () => [...preferencesQueryKeys.all] as const,
}

// TanStack Query hooks following the architectural patterns
export function usePreferences() {
  return useQuery({
    queryKey: preferencesQueryKeys.preferences(),
    queryFn: async (): Promise<AppPreferences> => {
      logger.debug('Loading preferences from backend')
      const result = await commands.loadPreferences()

      if (result.status === 'error') {
        // The backend already returns defaults when preferences.json
        // does not exist, so an error means the file exists but could
        // not be read or parsed. Never substitute defaults here: callers
        // save `{ ...preferences, x }`, which would overwrite the user's
        // file (recent repos, bd path, ...) with those defaults. Leaving
        // `data` undefined keeps every save path disabled instead.
        const description = formatError(result.error)
        logger.error('Failed to load preferences', { error: result.error })
        toast.error(i18n.t('toast.error.preferencesLoadFailed'), {
          description,
        })
        throw new Error(description)
      }

      logger.info('Preferences loaded successfully', {
        preferences: result.data,
      })
      return result.data
    },
    // A read/parse failure is deterministic; retrying only repeats the toast.
    retry: false,
    staleTime: 1000 * 60 * 5, // 5 minutes
    gcTime: 1000 * 60 * 10, // 10 minutes
  })
}

export function useSavePreferences() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (preferences: AppPreferences) => {
      logger.debug('Saving preferences to backend', { preferences })
      const result = await commands.savePreferences(preferences)

      if (result.status === 'error') {
        logger.error('Failed to save preferences', {
          error: result.error,
          preferences,
        })
        const description = formatError(result.error)
        toast.error(i18n.t('toast.error.preferencesSaveFailed'), {
          description,
        })
        throw new Error(description)
      }

      logger.info('Preferences saved successfully')
    },
    onSuccess: (_, preferences) => {
      // Update the cache with the new preferences
      queryClient.setQueryData(preferencesQueryKeys.preferences(), preferences)
      logger.info('Preferences cache updated')
      toast.success(i18n.t('toast.success.preferencesSaved'))
    },
  })
}

/** The rule thresholds in force, all three set. */
export type Rules = Required<RuleSettings>

/**
 * The thresholds of the issue rules (Tempo-01 package 5): Rust holds
 * them with the preferences and decides with them; this is the UI's
 * copy for display and for the badges' clock. `undefined` while the
 * preferences load.
 */
export function useRules(): Rules | undefined {
  const { data } = usePreferences()
  const rules = data?.rules
  if (
    rules?.orphan_hours === undefined ||
    rules.stale_blocked_days === undefined ||
    rules.due_soon_hours === undefined
  ) {
    return undefined
  }
  return rules as Rules
}

/**
 * Keep every window's copy of the preferences in step with Rust: each
 * save sends `preferences-changed` with what was saved. Returns the
 * unlisten.
 */
export async function installPreferencesSync(
  client: QueryClient
): Promise<() => void> {
  return listen<AppPreferences>('preferences-changed', event => {
    client.setQueryData(preferencesQueryKeys.preferences(), event.payload)
  })
}

/** Where the orphan threshold lived before Tempo-01 package 5. */
const LEGACY_AGENT_PREFS = 'collier-agent-prefs'

/**
 * Move a threshold set in the old local store into the preferences
 * (once), then drop the old entry.
 */
export async function migrateLegacyAgentPrefs(): Promise<void> {
  const raw = localStorage.getItem(LEGACY_AGENT_PREFS)
  if (raw === null) return
  try {
    const hours = Number(
      (JSON.parse(raw) as { state?: { orphanHours?: unknown } }).state
        ?.orphanHours
    )
    const loaded = await commands.loadPreferences()
    if (loaded.status !== 'ok') return
    const rules = loaded.data.rules
    if (
      Number.isInteger(hours) &&
      hours > 0 &&
      rules !== undefined &&
      hours !== rules.orphan_hours
    ) {
      const saved = await commands.savePreferences({
        ...loaded.data,
        rules: { ...rules, orphan_hours: hours },
      })
      if (saved.status !== 'ok') return
    }
    localStorage.removeItem(LEGACY_AGENT_PREFS)
  } catch (error) {
    logger.warn('Old agent preferences not moved', { error })
  }
}
