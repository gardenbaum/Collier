/**
 * BdNotInPath — blocking modal shown when Collier cannot use `bd`.
 *
 * Calls `commands.checkBdVersionCmd(repoPath)` on mount and whenever
 * the open project changes: a project's `mise.toml` may bring the `bd`,
 * so the check runs for the project, not only globally. When it fails, `diagnoseBdCmd` says why
 * (nothing installed, mise config not trusted or not installed, a
 * stale path setting, a binary that does not start, …) and the modal
 * shows each cause with its fix, the install commands for the user's
 * system and every place that was searched. The user can:
 *   - fix it and click "Recheck"
 *   - enter the path of an existing `bd` (the `bd_path` preference)
 *   - on the start screen, go on to choose a project whose `mise.toml`
 *     provides `bd`; in a project, switch to another one
 *   - quit
 */
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { commands, type BdDiagnosis } from '@/lib/tauri-bindings'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { usePreferences, useSavePreferences } from '@/services/preferences'
import { useWorkspaceStore } from '@/store/workspace-store'
import { palette } from '@/lib/design-tokens'
import { logger } from '@/lib/logger'
import { BootstrapDialog } from './BootstrapDialog'
import { CommandBlock } from './CommandBlock'
import { QuitButton } from './QuitButton'
import {
  installOptions,
  problemView,
  toPlatform,
  whereCommand,
} from './bd-diagnosis'

type ProbeState = 'missing' | 'present'

interface Probe {
  state: ProbeState
  diagnosis: BdDiagnosis | null
}

const outlineStyle = {
  backgroundColor: palette.bg,
  color: palette.textPrimary,
  borderColor: palette.textPrimary,
  borderRadius: 0,
}

/**
 * Check `bd` for `cwd`; on failure, ask the backend why. `null` when
 * the answer came too late to matter (`isStale`).
 */
async function probe(
  cwd: string | null,
  isStale: () => boolean
): Promise<Probe | null> {
  let result: Awaited<ReturnType<typeof commands.checkBdVersionCmd>> | null =
    null
  try {
    result = await commands.checkBdVersionCmd(cwd)
  } catch (err) {
    if (!isStale()) logger.error('bd check threw', { err })
  }
  if (isStale()) return null
  if (result?.status === 'ok') return { state: 'present', diagnosis: null }
  if (result && result.error.type !== 'BdNotInPath') {
    logger.warn('bd check returned unexpected error', { error: result.error })
  }
  let diagnosis: BdDiagnosis | null = null
  try {
    diagnosis = await commands.diagnoseBdCmd(cwd)
  } catch (err) {
    logger.error('bd diagnosis threw', { err })
  }
  // Installed between the two calls.
  const usable =
    diagnosis?.found?.version != null && diagnosis.problems.length === 0
  if (isStale()) return null
  return usable
    ? { state: 'present', diagnosis: null }
    : { state: 'missing', diagnosis }
}

export function BdNotInPath() {
  const { t } = useTranslation()
  const repoPath = useWorkspaceStore(state => state.repoPath)
  const [result, setResult] = useState<Probe | null>(null)
  const [isRechecking, setIsRechecking] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const [bdPath, setBdPath] = useState('')
  const [notFoundAt, setNotFoundAt] = useState<string | null>(null)
  const { data: preferences } = usePreferences()
  const savePreferences = useSavePreferences()

  // Probe on mount and for every project. The promise callback is the
  // only place that mutates `result`, so the effect body itself never
  // calls setState synchronously.
  useEffect(() => {
    let cancelled = false
    void probe(repoPath, () => cancelled).then(next => {
      if (next) setResult(next)
    })
    return () => {
      cancelled = true
    }
  }, [repoPath])

  const recheck = useCallback(async (): Promise<ProbeState> => {
    setIsRechecking(true)
    try {
      const cwd = useWorkspaceStore.getState().repoPath
      // Another project opened meanwhile has its own probe.
      const next = await probe(
        cwd,
        () => useWorkspaceStore.getState().repoPath !== cwd
      )
      if (next) setResult(next)
      return next?.state ?? 'present'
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

  const open = result?.state === 'missing' && (repoPath !== null || !dismissed)
  const diagnosis = result?.diagnosis ?? null
  const platform = toPlatform(diagnosis?.platform)
  const found = diagnosis?.found ?? null
  const projectGone = (diagnosis?.problems ?? []).find(
    p => p.kind === 'project_missing'
  )
  // The dialog's own description already tells that the folder is gone.
  const problems = (diagnosis?.problems ?? [])
    .filter(p => p !== projectGone)
    .map(p => problemView(p, platform))
  // A working bd that only the folder check stopped needs no install.
  const broken = found !== null && found.version == null
  const needsBd = found === null || broken

  const heading = (): { title: string; description: string } => {
    if (projectGone)
      return {
        title: t('beads.bdSetup.titleProjectGone'),
        description: t('beads.bdSetup.descriptionProjectGone', {
          path: projectGone.path,
        }),
      }
    if (broken)
      return {
        title: t('beads.bdSetup.titleBroken'),
        description: t('beads.bdSetup.descriptionBroken', { path: found.path }),
      }
    return {
      title: t('beads.bootstrap.bdNotInPath'),
      description: repoPath
        ? t('beads.bdSetup.descriptionProject', { path: repoPath })
        : t('beads.bdSetup.descriptionGlobal'),
    }
  }

  return (
    <BootstrapDialog
      open={open}
      {...heading()}
      footer={
        <>
          <Button
            type="button"
            onClick={handleRecheck}
            variant="outline"
            disabled={isRechecking}
            className="border-2"
            style={outlineStyle}
          >
            {isRechecking
              ? t('beads.bootstrap.rechecking')
              : t('beads.bootstrap.recheck')}
          </Button>
          {repoPath === null ? (
            <Button
              type="button"
              variant="outline"
              className="border-2"
              style={outlineStyle}
              onClick={() => setDismissed(true)}
            >
              {t('beads.bdSetup.chooseProject')}
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              className="border-2"
              style={outlineStyle}
              onClick={() => {
                setDismissed(true)
                useWorkspaceStore.getState().setRepoPath(null)
              }}
            >
              {t('beads.bdSetup.otherProject')}
            </Button>
          )}
          <QuitButton />
        </>
      }
    >
      <div
        className="flex max-h-[45vh] min-w-0 flex-col gap-6 overflow-y-auto pr-2"
        data-testid="bd-setup-body"
      >
        {problems.length > 0 && (
          <section className="flex flex-col gap-3" data-testid="bd-problems">
            <h3 className="text-sm font-bold">
              {t('beads.bdSetup.problemsHeading')}
            </h3>
            <ul className="flex flex-col gap-4">
              {problems.map(view => (
                <li
                  key={`${view.textKey}:${Object.values(view.params).join('|')}`}
                  className="flex flex-col gap-2"
                >
                  <p className="text-sm">{t(view.textKey, view.params)}</p>
                  {view.fixKey && (
                    <p className="text-sm" style={{ color: palette.textMuted }}>
                      {t(view.fixKey)}
                    </p>
                  )}
                  {view.command && <CommandBlock command={view.command} />}
                </li>
              ))}
            </ul>
          </section>
        )}

        {needsBd && (
          <section className="flex flex-col gap-3" data-testid="bd-install">
            <h3 className="text-sm font-bold">
              {t('beads.bdSetup.installHeading')}
            </h3>
            {installOptions(platform, repoPath).map(option => (
              <div key={option.command} className="flex flex-col gap-1">
                <span className="text-sm" style={{ color: palette.textMuted }}>
                  {t(option.labelKey)}
                </span>
                <CommandBlock command={option.command} />
              </div>
            ))}
          </section>
        )}

        {needsBd && (
          <form
            className="flex flex-col gap-2"
            onSubmit={handleUsePath}
            data-testid="bd-path-form"
          >
            <label htmlFor="bd-path-input" className="text-sm">
              {t('beads.bootstrap.bdPathLabel')}
            </label>
            <p className="text-sm" style={{ color: palette.textMuted }}>
              {t('beads.bdSetup.whereHint', {
                command: whereCommand(platform),
              })}
            </p>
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
                style={outlineStyle}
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
        )}

        {needsBd && diagnosis && diagnosis.searched.length > 0 && (
          <details className="text-sm" data-testid="bd-searched">
            <summary className="cursor-pointer">
              {t('beads.bdSetup.searchedHeading', {
                count: diagnosis.searched.length,
              })}
            </summary>
            <ul className="mt-2 flex flex-col gap-1 font-mono text-xs">
              {diagnosis.searched.map((step, index) => (
                <li key={`${index}:${step.detail}`}>
                  {t(`beads.bdSetup.source.${step.source}`)}: {step.detail}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </BootstrapDialog>
  )
}
