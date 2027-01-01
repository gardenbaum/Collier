/**
 * SettingsFileField — export Collier's settings to a JSON file and
 * import them again, here or on another computer (wave 2027 B7).
 *
 * The file leaves out the recent folders and the MCP token; import
 * keeps this computer's ones. Rust reads and checks the file, the
 * frontend saves the result through the normal save, so every window
 * follows, and applies theme, language and the Quick Pane shortcut.
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  open as openDialog,
  save as saveDialog,
} from '@tauri-apps/plugin-dialog'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { SettingsField } from '../shared/SettingsComponents'
import { usePreferences, useSavePreferences } from '@/services/preferences'
import { commands } from '@/lib/tauri-bindings'
import { formatBdError } from '@/lib/error-format'
import { initializeLanguage } from '@/i18n/language-init'
import { useTheme } from '@/hooks/use-theme'
import { logger } from '@/lib/logger'

const JSON_FILTER = [{ name: 'JSON', extensions: ['json'] }]

export function SettingsFileField({ disabled }: { disabled: boolean }) {
  const { t } = useTranslation()
  const { data: preferences } = usePreferences()
  const savePreferences = useSavePreferences()
  const { setTheme } = useTheme()
  const [busy, setBusy] = useState(false)

  const handleExport = async () => {
    const file = await saveDialog({
      defaultPath: 'collier-settings.json',
      filters: JSON_FILTER,
    })
    if (typeof file !== 'string') return
    const result = await commands.exportPreferences(file)
    if (result.status === 'error') {
      toast.error(t('preferences.general.exportFailed'), {
        description: formatBdError(result.error),
      })
      return
    }
    toast.success(t('preferences.general.exported'))
  }

  const handleImport = async () => {
    if (!preferences) return
    const file = await openDialog({ multiple: false, filters: JSON_FILTER })
    if (typeof file !== 'string') return
    setBusy(true)
    const oldShortcut = preferences.quick_pane_shortcut ?? null
    let reregistered = false
    try {
      const result = await commands.importPreferences(file)
      if (result.status === 'error') {
        toast.error(t('preferences.general.importFailed'), {
          description: formatBdError(result.error),
        })
        return
      }
      const imported = { ...result.data }
      const shortcut = imported.quick_pane_shortcut ?? null
      if (shortcut !== (preferences.quick_pane_shortcut ?? null)) {
        const registered = await commands.updateQuickPaneShortcut(shortcut)
        if (registered.status === 'error') {
          // Keep the shortcut that works here rather than one the OS refused.
          logger.warn('Imported shortcut not registered', {
            error: registered.error,
          })
          imported.quick_pane_shortcut = preferences.quick_pane_shortcut
        } else {
          reregistered = true
        }
      }
      await savePreferences.mutateAsync(imported)
      setTheme(imported.theme as 'light' | 'dark' | 'system')
      await initializeLanguage(imported.language ?? null)
      toast.success(t('preferences.general.imported'))
    } catch (error) {
      // useSavePreferences already surfaced the error toast. The saved
      // shortcut stays the old one, so the OS must use it again.
      logger.error('Failed to import settings', { error })
      if (reregistered) await commands.updateQuickPaneShortcut(oldShortcut)
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingsField
      label={t('preferences.general.settingsFile')}
      description={t('preferences.general.settingsFileDescription')}
    >
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={() => void handleExport()}
          disabled={disabled}
          data-testid="settings-export"
        >
          {t('preferences.general.export')}
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => void handleImport()}
          disabled={disabled || busy}
          data-testid="settings-import"
        >
          {t('preferences.general.import')}
        </Button>
      </div>
    </SettingsField>
  )
}
