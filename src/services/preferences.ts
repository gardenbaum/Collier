import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import i18n from '@/i18n/config'
import { formatError } from '@/lib/error-format'
import { logger } from '@/lib/logger'
import { commands, type AppPreferences } from '@/lib/tauri-bindings'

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
