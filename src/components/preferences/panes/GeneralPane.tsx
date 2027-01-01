/**
 * GeneralPane — Collier's "General" preferences page.
 *
 * Persistent settings: the Quick Pane keyboard shortcut and the
 * optional path to the `bd` executable (empty = auto-detect).
 */
import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ShortcutPicker } from '../ShortcutPicker'
import { SettingsField, SettingsSection } from '../shared/SettingsComponents'
import { usePreferences, useSavePreferences } from '@/services/preferences'
import { commands } from '@/lib/tauri-bindings'
import {
  normalizeMode,
  type AgentNotificationMode,
} from '@/lib/agent-notifications'
import { logger } from '@/lib/logger'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import type { AppPreferences, RuleSettings } from '@/lib/tauri-bindings'

const BD_EXECUTABLE_QUERY_KEY = ['bd-executable-path'] as const

/**
 * Path to `bd` as the runner resolves it right now, or `null` when no
 * install can be found. Shown next to the override so the user sees
 * what auto-detection picked.
 */
function useBdExecutablePath() {
  return useQuery({
    queryKey: BD_EXECUTABLE_QUERY_KEY,
    queryFn: async () => {
      const result = await commands.bdExecutablePathCmd()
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

/** The offered choices plus `current` when it is not one of them. */
function withCurrent(choices: readonly number[], current: number): number[] {
  return choices.includes(current)
    ? [...choices]
    : [...choices, current].sort((a, b) => a - b)
}

/** Thresholds offered for the issue rules (`beads/rules.rs`). */
const ORPHAN_HOUR_CHOICES = [4, 8, 12, 24, 48, 72, 168] as const
const STALE_BLOCKED_DAY_CHOICES = [1, 3, 7, 14, 30] as const
const DUE_SOON_HOUR_CHOICES = [12, 24, 48, 72, 168] as const

/** One threshold of the issue rules as a select. */
function RuleSelect({
  rule,
  choices,
  label,
  description,
  choice,
  testId,
  preferences,
  onSave,
}: {
  rule: keyof RuleSettings
  choices: readonly number[]
  label: string
  description: string
  choice: (count: number) => string
  testId: string
  preferences: AppPreferences | undefined
  onSave: (rules: RuleSettings) => void
}) {
  const value = preferences?.rules?.[rule]
  return (
    <SettingsField label={label} description={description}>
      <NativeSelect
        data-testid={testId}
        aria-label={label}
        value={value === undefined ? '' : String(value)}
        disabled={preferences === undefined}
        onChange={e =>
          onSave({ ...preferences?.rules, [rule]: Number(e.target.value) })
        }
      >
        {(value === undefined ? choices : withCurrent(choices, value)).map(
          count => (
            <NativeSelectOption key={count} value={String(count)}>
              {choice(count)}
            </NativeSelectOption>
          )
        )}
      </NativeSelect>
    </SettingsField>
  )
}

/** Auto-sync intervals offered in minutes; 0 = off. */
const AUTO_SYNC_CHOICES = [0, 1, 5, 15, 30, 60] as const

const AGENT_NOTIFICATION_MODES: readonly AgentNotificationMode[] = [
  'off',
  'background',
  'always',
]

export function GeneralPane() {
  const { t } = useTranslation()
  const { data: preferences } = usePreferences()
  const savePreferences = useSavePreferences()
  const queryClient = useQueryClient()

  const refreshBdExecutablePath = () =>
    queryClient.invalidateQueries({ queryKey: BD_EXECUTABLE_QUERY_KEY })

  const handleRulesSave = (rules: RuleSettings) => {
    if (!preferences) return
    savePreferences
      .mutateAsync({ ...preferences, rules })
      .catch((error: unknown) => {
        // useSavePreferences already surfaced the error toast.
        logger.error('Failed to save the rule thresholds', { error })
      })
  }

  const handleBdPathSave = async (bdPath: string | null) => {
    if (!preferences) return
    try {
      await savePreferences.mutateAsync({ ...preferences, bd_path: bdPath })
    } catch (error) {
      // useSavePreferences already surfaced the error toast.
      logger.error('Failed to save bd path', { error })
    }
    await refreshBdExecutablePath()
  }

  const handleAutoSyncChange = async (value: string) => {
    if (!preferences) return
    const minutes = Number(value)
    try {
      await savePreferences.mutateAsync({
        ...preferences,
        auto_sync_minutes: minutes > 0 ? minutes : null,
      })
    } catch (error) {
      logger.error('Failed to save auto-sync interval', { error })
    }
  }

  const handleAgentNotificationsChange = async (value: string) => {
    if (!preferences) return
    try {
      await savePreferences.mutateAsync({
        ...preferences,
        agent_notifications: value === 'background' ? null : value,
      })
    } catch (error) {
      logger.error('Failed to save agent notifications', { error })
    }
  }

  // Get the default shortcut from the backend
  const { data: defaultShortcut } = useQuery({
    queryKey: ['default-quick-pane-shortcut'],
    queryFn: async () => {
      return await commands.getDefaultQuickPaneShortcut()
    },
    staleTime: Infinity, // Never refetch - this is a constant
  })

  const handleShortcutChange = async (newShortcut: string | null) => {
    if (!preferences) return

    // Capture old shortcut for rollback if save fails
    const oldShortcut = preferences.quick_pane_shortcut ?? null

    logger.info('Updating quick pane shortcut', { oldShortcut, newShortcut })

    // First, try to register the new shortcut
    const result = await commands.updateQuickPaneShortcut(newShortcut)
    if (result.status === 'error') {
      logger.error('Failed to register shortcut', { error: result.error })
      toast.error(t('toast.error.shortcutFailed'), {
        description: result.error,
      })
      return
    }

    // If registration succeeded, try to save the preference
    try {
      await savePreferences.mutateAsync({
        ...preferences,
        quick_pane_shortcut: newShortcut,
      })
      toast.success(t('toast.success.shortcutUpdated'))
    } catch (error) {
      // Roll back the registration if save failed
      logger.error('Save failed after registration, rolling back', { error })
      await commands.updateQuickPaneShortcut(oldShortcut)
      toast.error(t('toast.error.shortcutSaveFailed'))
    }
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
      <SettingsSection title={t('preferences.general.keyboardShortcuts')}>
        <SettingsField
          label={t('preferences.general.quickPaneShortcut')}
          description={t('preferences.general.quickPaneShortcutDescription')}
        >
          <ShortcutPicker
            value={preferences?.quick_pane_shortcut ?? null}
            // Fallback matches DEFAULT_QUICK_PANE_SHORTCUT in src-tauri/src/lib.rs
            defaultValue={defaultShortcut ?? 'CommandOrControl+Shift+.'}
            onChange={handleShortcutChange}
            disabled={!preferences || savePreferences.isPending}
          />
        </SettingsField>
      </SettingsSection>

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

      <SettingsSection title={t('preferences.general.agentNotifications')}>
        <SettingsField
          label={t('preferences.general.agentNotifications')}
          description={t('preferences.general.agentNotificationsDescription')}
        >
          <NativeSelect
            data-testid="agent-notifications"
            aria-label={t('preferences.general.agentNotifications')}
            value={normalizeMode(preferences?.agent_notifications)}
            disabled={!preferences || savePreferences.isPending}
            onChange={e => void handleAgentNotificationsChange(e.target.value)}
          >
            {AGENT_NOTIFICATION_MODES.map(mode => (
              <NativeSelectOption key={mode} value={mode}>
                {t(`preferences.general.agentNotifications.${mode}`)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </SettingsField>
      </SettingsSection>

      <SettingsSection title={t('preferences.general.rules')}>
        <RuleSelect
          rule="orphan_hours"
          choices={ORPHAN_HOUR_CHOICES}
          label={t('preferences.general.orphanHours')}
          description={t('preferences.general.orphanHoursDescription')}
          choice={count =>
            t('preferences.general.orphanHoursChoice', { count })
          }
          testId="orphan-hours"
          preferences={preferences}
          onSave={handleRulesSave}
        />
        <RuleSelect
          rule="stale_blocked_days"
          choices={STALE_BLOCKED_DAY_CHOICES}
          label={t('preferences.general.staleBlockedDays')}
          description={t('preferences.general.staleBlockedDaysDescription')}
          choice={count =>
            t('preferences.general.staleBlockedDaysChoice', { count })
          }
          testId="stale-blocked-days"
          preferences={preferences}
          onSave={handleRulesSave}
        />
        <RuleSelect
          rule="due_soon_hours"
          choices={DUE_SOON_HOUR_CHOICES}
          label={t('preferences.general.dueSoonHours')}
          description={t('preferences.general.dueSoonHoursDescription')}
          choice={count =>
            t('preferences.general.dueSoonHoursChoice', { count })
          }
          testId="due-soon-hours"
          preferences={preferences}
          onSave={handleRulesSave}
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
