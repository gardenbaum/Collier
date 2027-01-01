/**
 * KeyboardPane — the Quick Pane's global shortcut and a way to the
 * list of all keyboard shortcuts (wave 2027 B7).
 *
 * The shortcut change registers with the OS first and only then
 * saves; a failed save rolls the OS registration back.
 */
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ShortcutPicker } from '../ShortcutPicker'
import { SettingsField, SettingsSection } from '../shared/SettingsComponents'
import { usePreferences, useSavePreferences } from '@/services/preferences'
import { commands } from '@/lib/tauri-bindings'
import { logger } from '@/lib/logger'
import { Button } from '@/components/ui/button'
import { useUIStore } from '@/store/ui-store'

export function KeyboardPane() {
  const { t } = useTranslation()
  const { data: preferences } = usePreferences()
  const savePreferences = useSavePreferences()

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

  const showAllShortcuts = () => {
    const { setPreferencesOpen, setShortcutsOpen } = useUIStore.getState()
    setPreferencesOpen(false)
    setShortcutsOpen(true)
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
        <SettingsField
          label={t('preferences.keyboard.allShortcuts')}
          description={t('preferences.keyboard.allShortcutsDescription')}
        >
          <Button
            type="button"
            variant="outline"
            onClick={showAllShortcuts}
            data-testid="prefs-show-shortcuts"
          >
            {t('preferences.keyboard.showAll')}
          </Button>
        </SettingsField>
      </SettingsSection>
    </div>
  )
}
