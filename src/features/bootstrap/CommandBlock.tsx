/**
 * CommandBlock — a terminal command in a bordered block with a copy
 * button (bootstrap dialogs: install commands, fixes for `bd`).
 */
import { useTranslation } from 'react-i18next'
import { Copy } from 'lucide-react'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { Button } from '@/components/ui/button'
import { palette } from '@/lib/design-tokens'
import { logger } from '@/lib/logger'

export function CommandBlock({ command }: { command: string }) {
  const { t } = useTranslation()

  const handleCopy = async () => {
    try {
      await writeText(command)
    } catch (err) {
      logger.error('Failed to copy command', { err })
    }
  }

  return (
    <div
      data-testid="command-block"
      className="flex items-stretch gap-0 border-2"
      style={{
        backgroundColor: palette.bg,
        borderColor: palette.textPrimary,
        borderRadius: 0,
      }}
    >
      <code
        data-testid="command-text"
        className="m-0 flex-1 overflow-x-auto p-3 font-mono text-sm break-all whitespace-pre-wrap"
        style={{ color: palette.textPrimary }}
      >
        {command}
      </code>
      <Button
        type="button"
        onClick={handleCopy}
        variant="outline"
        aria-label={t('beads.bdSetup.copyCommand', { command })}
        className="h-auto border-0 border-l-2 px-4"
        style={{
          backgroundColor: palette.bg,
          color: palette.textPrimary,
          borderLeftColor: palette.textPrimary,
          borderRadius: 0,
        }}
      >
        <Copy className="size-4" aria-hidden="true" />
        <span>{t('beads.bootstrap.copy')}</span>
      </Button>
    </div>
  )
}
