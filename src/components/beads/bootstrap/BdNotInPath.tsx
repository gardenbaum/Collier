/**
 * BdNotInPath — full-screen blocking modal shown when `bd` is not on PATH.
 *
 * On mount, calls `commands.checkBdVersionCmd()`. If the result is
 * `Result.error { type: "BdNotInPath" }`, the modal renders and blocks
 * the rest of the app shell. The user can either:
 *   - Install `bd` and click "Recheck" to re-probe
 *   - Enter the path of an existing `bd` (saved as the `bd_path`
 *     preference) when auto-detection cannot find it
 *   - Click "Quit" to close the app
 *
 * Styled per the Bauhaus + Swiss system: hard edges (`radius: 0`),
 * `space[4]` (16px) padding, theme palette colors; `palette.danger` is
 * used only on the destructive Quit button.
 */
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { Copy } from 'lucide-react'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { commands } from '@/lib/tauri-bindings'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { usePreferences, useSavePreferences } from '@/services/preferences'
import { palette } from '@/lib/design-tokens'
import { logger } from '@/lib/logger'
import { BootstrapDialog } from './BootstrapDialog'
import { QuitButton } from './QuitButton'

const INSTALL_COMMAND = 'brew install beads'

type ProbeState = 'missing' | 'present'

function interpretCheckResult(
  result: Awaited<ReturnType<typeof commands.checkBdVersionCmd>>
): ProbeState {
  if (result.status === 'ok') return 'present'
  if (result.error.type === 'BdNotInPath') return 'missing'
  logger.warn('bd check returned unexpected error', { error: result.error })
  return 'missing'
}

export function BdNotInPath() {
  const { t } = useTranslation()
  const [state, setState] = useState<ProbeState | null>(null)
  const [isRechecking, setIsRechecking] = useState(false)
  const [bdPath, setBdPath] = useState('')
  const [notFoundAt, setNotFoundAt] = useState<string | null>(null)
  const { data: preferences } = usePreferences()
  const savePreferences = useSavePreferences()

  // Initial probe — runs once on mount. The promise callbacks are the
  // only places that mutate `state`, so the effect body itself never
  // calls setState synchronously.
  useEffect(() => {
    let cancelled = false
    commands
      .checkBdVersionCmd()
      .then(result => {
        if (cancelled) return
        setState(interpretCheckResult(result))
      })
      .catch(err => {
        if (cancelled) return
        logger.error('bd check threw', { err })
        setState('missing')
      })
    return () => {
      cancelled = true
    }
  }, [])

  const recheck = useCallback(async (): Promise<ProbeState> => {
    setIsRechecking(true)
    try {
      const next = interpretCheckResult(await commands.checkBdVersionCmd())
      setState(next)
      return next
    } catch (err) {
      logger.error('bd check threw', { err })
      setState('missing')
      return 'missing'
    } finally {
      setIsRechecking(false)
    }
  }, [])

  const handleRecheck = useCallback(async () => {
    setNotFoundAt(null)
    await recheck()
  }, [recheck])

  const handleUsePath = async (event: FormEvent) => {
    event.preventDefault()
    const path = bdPath.trim()
    if (!path || !preferences) return
    setNotFoundAt(null)
    try {
      await savePreferences.mutateAsync({ ...preferences, bd_path: path })
    } catch (err) {
      // useSavePreferences already surfaced the error toast.
      logger.error('Failed to save bd path', { err })
      return
    }
    if ((await recheck()) === 'missing') setNotFoundAt(path)
  }

  const handleCopy = useCallback(async () => {
    try {
      await writeText(INSTALL_COMMAND)
    } catch (err) {
      logger.error('Failed to copy install command', { err })
    }
  }, [])

  const open = state === 'missing'

  return (
    <BootstrapDialog
      open={open}
      title={t('beads.bootstrap.bdNotInPath')}
      description={
        <Trans
          i18nKey="beads.bootstrap.installInstructions"
          components={{ code: <code className="font-mono" /> }}
        />
      }
      footer={
        <>
          <Button
            type="button"
            onClick={handleRecheck}
            variant="outline"
            disabled={isRechecking}
            className="border-2"
            style={{
              backgroundColor: palette.bg,
              color: palette.textPrimary,
              borderColor: palette.textPrimary,
              borderRadius: 0,
            }}
          >
            {isRechecking
              ? t('beads.bootstrap.rechecking')
              : t('beads.bootstrap.recheck')}
          </Button>
          <QuitButton />
        </>
      }
    >
      <div
        data-testid="install-command-block"
        className="flex items-stretch gap-0 border-2"
        style={{
          backgroundColor: palette.bg,
          borderColor: palette.textPrimary,
          borderRadius: 0,
        }}
      >
        <pre
          data-testid="install-command"
          className="m-0 flex-1 overflow-x-auto p-4 font-mono text-sm"
          style={{
            backgroundColor: palette.bg,
            color: palette.textPrimary,
            borderRadius: 0,
          }}
        >
          {INSTALL_COMMAND}
        </pre>
        <Button
          type="button"
          onClick={handleCopy}
          variant="outline"
          aria-label={t('beads.bootstrap.copyInstallCommand')}
          className="border-0 border-l-2 px-4"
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
      <form
        className="mt-4 flex flex-col gap-2"
        onSubmit={handleUsePath}
        data-testid="bd-path-form"
      >
        <label htmlFor="bd-path-input" className="text-sm">
          {t('beads.bootstrap.bdPathLabel')}
        </label>
        <div className="flex items-stretch gap-0">
          <Input
            id="bd-path-input"
            value={bdPath}
            onChange={e => setBdPath(e.target.value)}
            placeholder={t('beads.bootstrap.bdPathPlaceholder')}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            className="h-auto flex-1 border-2 font-mono"
            style={{ borderColor: palette.textPrimary, borderRadius: 0 }}
          />
          <Button
            type="submit"
            variant="outline"
            disabled={
              !preferences ||
              bdPath.trim().length === 0 ||
              savePreferences.isPending ||
              isRechecking
            }
            className="h-auto border-2 border-l-0 px-4"
            style={{
              backgroundColor: palette.bg,
              color: palette.textPrimary,
              borderColor: palette.textPrimary,
              borderRadius: 0,
            }}
          >
            {t('beads.bootstrap.useBdPath')}
          </Button>
        </div>
        {notFoundAt && (
          <p role="alert" className="text-sm" data-testid="bd-path-error">
            {t('beads.bootstrap.bdPathNotFound', { path: notFoundAt })}
          </p>
        )}
      </form>
    </BootstrapDialog>
  )
}
