/**
 * GeneralPane — Collier's "General" preferences page.
 *
 * The `bd` executable (empty = auto-detect), automatic sync, the
 * settings file (export/import) and reset to defaults. The Quick Pane
 * shortcut lives in KeyboardPane, the agent settings in AgentsPane.
 */
import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { SettingsFileField } from './SettingsFileField'
import { SettingsField, SettingsSection } from '../shared/SettingsComponents'
import { usePreferences, useSavePreferences } from '@/services/preferences'
import { useSavePatch } from '../shared/use-save-patch'
import { commands } from '@/lib/tauri-bindings'
import { logger } from '@/lib/logger'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import type { AppPreferences } from '@/lib/tauri-bindings'
import { useWorkspaceStore } from '@/store/workspace-store'

const BD_EXECUTABLE_QUERY_KEY = ['bd-executable-path'] as const

/**
 * Path to `bd` as the runner resolves it right now for the open
 * project (its mise or `node_modules` toolchain may bring its own), or
 * `null` when no install can be found. Shown next to the override so
 * the user sees what auto-detection picked.
 */
function useBdExecutablePath() {
  const repoPath = useWorkspaceStore(state => state.repoPath)
  return useQuery({
    queryKey: [...BD_EXECUTABLE_QUERY_KEY, repoPath],
    queryFn: async () => {
      const result = await commands.bdExecutablePathCmd(repoPath)
      return result.status === 'ok' ? result.data : null
    },
  })
}

interface BdPathFieldProps {
  preferences: AppPreferences | undefined
  disabled: boolean
  onSave: (bdPath: string | null) => Promise<void>
}

/**
 * Text field for `AppPreferences.bd_path`. Keyed on the saved value by
 * the parent, so the draft resets whenever the stored path changes
 * (save, reset to defaults).
 */
function BdPathField({ preferences, disabled, onSave }: BdPathFieldProps) {
  const { t } = useTranslation()
  const saved = preferences?.bd_path ?? ''
  const [draft, setDraft] = useState(saved)
  const { data: inUse, isPending } = useBdExecutablePath()
  const trimmed = draft.trim()

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    await onSave(trimmed.length > 0 ? trimmed : null)
  }

  return (
    <form className="space-y-2" onSubmit={handleSubmit}>
      <div className="flex gap-2">
        <Input
          value={draft}
          onChange={e => setDraft(e.target.value)}
          placeholder={t('preferences.general.bdPathPlaceholder')}
          aria-label={t('preferences.general.bdPath')}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          className="font-mono"
          data-testid="bd-path-input"
        />
        <Button
          type="submit"
          variant="outline"
          disabled={disabled || trimmed === saved.trim()}
          data-testid="bd-path-save"
        >
          {t('preferences.general.bdPathSave')}
        </Button>
      </div>
      {!isPending && (
        <p
          className="font-mono text-sm text-muted-foreground"
          data-testid="bd-path-in-use"
        >
          {inUse
            ? t('preferences.general.bdPathInUse', { path: inUse })
            : t('preferences.general.bdPathMissing')}
        </p>
      )}
    </form>
  )
}

/** Auto-sync intervals offered in minutes; 0 = off. */
const AUTO_SYNC_CHOICES = [0, 1, 5, 15, 30, 60] as const

export function GeneralPane() {
  const { t } = useTranslation()
  const { data: preferences } = usePreferences()
  const savePreferences = useSavePreferences()
  const queryClient = useQueryClient()

  const refreshBdExecutablePath = () =>
    queryClient.invalidateQueries({ queryKey: BD_EXECUTABLE_QUERY_KEY })

  const save = useSavePatch()

  const handleBdPathSave = async (bdPath: string | null) => {
    await save({ bd_path: bdPath }, 'bd path')
    await refreshBdExecutablePath()
  }

  const handleAutoSyncChange = (value: string) => {
    const minutes = Number(value)
    return save(
      { auto_sync_minutes: minutes > 0 ? minutes : null },
      'auto-sync interval'
    )
  }

  const handleResetToDefaults = async () => {
    if (!preferences) return
    const oldShortcut = preferences.quick_pane_shortcut ?? null
    try {
      // Unregister the OS-level shortcut first so prefs and OS state
      // stay in sync — otherwise the user's custom shortcut would keep
      // firing until the next app restart when the null pref is read
      // back in.
      const unregisterResult = await commands.updateQuickPaneShortcut(null)
      if (unregisterResult.status === 'error') {
        logger.error('Failed to unregister shortcut on reset', {
          error: unregisterResult.error,
        })
        toast.error(t('toast.error.shortcutFailed'), {
          description: unregisterResult.error,
        })
        return
      }
      const defaults = await commands.defaultPreferences()
      await savePreferences.mutateAsync({
        ...preferences,
        theme: 'system',
        language: null,
        quick_pane_shortcut: null,
        recent_repos: [],
        bd_path: null,
        auto_sync_minutes: null,
        rules: defaults.rules,
        agent_notifications: null,
      })
      await refreshBdExecutablePath()
      toast.success(t('preferences.common.resetToDefaultsSuccess'))
    } catch (error) {
      // Best-effort rollback: re-register the old OS shortcut so the
      // user's "back to my custom shortcut" mental model holds.
      await commands.updateQuickPaneShortcut(oldShortcut)
      logger.error('Failed to reset preferences', { error })
      toast.error(t('preferences.common.resetToDefaultsError'))
    }
  }

  return (
    <div className="space-y-6">
      <SettingsSection title={t('preferences.general.beadsCli')}>
        <SettingsField
          label={t('preferences.general.bdPath')}
          description={t('preferences.general.bdPathDescription')}
        >
          <BdPathField
            key={preferences?.bd_path ?? ''}
            preferences={preferences}
            disabled={!preferences || savePreferences.isPending}
            onSave={handleBdPathSave}
          />
        </SettingsField>
      </SettingsSection>

      <SettingsSection title={t('preferences.general.sync')}>
        <SettingsField
          label={t('preferences.general.autoSync')}
          description={t('preferences.general.autoSyncDescription')}
        >
          <NativeSelect
            data-testid="auto-sync-minutes"
            aria-label={t('preferences.general.autoSync')}
            value={String(preferences?.auto_sync_minutes ?? 0)}
            disabled={!preferences || savePreferences.isPending}
            onChange={e => void handleAutoSyncChange(e.target.value)}
          >
            {AUTO_SYNC_CHOICES.map(minutes => (
              <NativeSelectOption key={minutes} value={String(minutes)}>
                {minutes === 0
                  ? t('preferences.general.autoSyncOff')
                  : t('preferences.general.autoSyncEvery', { count: minutes })}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </SettingsField>
      </SettingsSection>

      <SettingsSection title={t('preferences.general.settingsFile')}>
        <SettingsFileField
          disabled={!preferences || savePreferences.isPending}
        />
      </SettingsSection>

      <SettingsSection title={t('preferences.common.dangerZone')}>
        <SettingsField
          label={t('preferences.common.resetToDefaults')}
          description={t('preferences.common.resetToDefaultsDescription')}
        >
          <Button
            type="button"
            variant="destructive"
            onClick={handleResetToDefaults}
            disabled={!preferences || savePreferences.isPending}
            data-testid="reset-to-defaults"
          >
            {t('preferences.common.resetToDefaults')}
          </Button>
        </SettingsField>
      </SettingsSection>
    </div>
  )
}
