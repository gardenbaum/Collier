import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { commands } from '@/lib/tauri-bindings'
import { FolderOpen, FolderPlus, Sparkles } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { ErrorNotice } from '@/components/atoms/ErrorNotice'
import { formatBdError } from '@/lib/error-format'
import { useUIStore } from '@/store/ui-store'
import { logger } from '@/lib/logger'

export interface RepoSelectionProps {
  /** Called with the absolute path of the repo the user picked. */
  onSelect: (path: string) => void
}

type CwdStatus = 'unknown' | 'ok' | 'not-a-repo'

/**
 * Bootstrap gate: lets the user pick the active beads repository.
 *
 * Three paths to selection:
 *   1. "Use CWD" link — visible only if `commands.detectBd(cwd)` succeeds.
 *   2. Native folder picker — always available.
 *   3. Recent-repositories list — populated from `AppPreferences.recent_repos`.
 *
 * On every successful selection we call `commands.addRecentRepo(path)`
 * (which dedups + caps at 10) so the next bootstrap reuses it.
 */
export function RepoSelection({ onSelect }: RepoSelectionProps) {
  const { t } = useTranslation()
  const [cwd, setCwd] = useState<string | null>(null)
  const [cwdStatus, setCwdStatus] = useState<CwdStatus>('unknown')
  const [recentRepos, setRecentRepos] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)

  useEffect(() => {
    let cancelled = false

    async function probe() {
      const cwdResult = await commands.getCurrentDir()
      if (cancelled) return
      if (cwdResult.status !== 'ok') {
        setCwdStatus('not-a-repo')
        return
      }
      const detectedCwd = cwdResult.data
      setCwd(detectedCwd)

      const detectResult = await commands.detectBd(detectedCwd)
      if (cancelled) return
      setCwdStatus(detectResult.status === 'ok' ? 'ok' : 'not-a-repo')

      const prefsResult = await commands.loadPreferences()
      if (cancelled) return
      if (prefsResult.status === 'ok') {
        setRecentRepos(prefsResult.data.recent_repos ?? [])
      }
    }

    probe().catch(error => {
      logger.error('RepoSelection probe failed', { error })
    })
    return () => {
      cancelled = true
    }
  }, [])

  const handleSelect = async (path: string) => {
    if (busy) return
    setBusy(true)
    try {
      const result = await commands.addRecentRepo(path)
      if (result.status === 'error') {
        logger.warn('addRecentRepo failed', { error: result.error })
      }
      onSelect(path)
    } finally {
      setBusy(false)
    }
  }

  const handlePickFolder = async () => {
    if (busy) return
    const picked = await openDialog({
      directory: true,
      multiple: false,
    })
    if (typeof picked === 'string') {
      await handleSelect(picked)
    }
  }

  /** bd init in a folder the user picks, then open it. */
  const handleNewProject = async () => {
    if (busy) return
    const picked = await openDialog({ directory: true, multiple: false })
    if (typeof picked !== 'string') return
    setError(null)
    setBusy(true)
    const result = await commands.bdInitProject(picked, null)
    setBusy(false)
    if (result.status === 'error') {
      setError(result.error)
      return
    }
    await handleSelect(result.data)
  }

  /** The sample project, then the short tour. */
  const handleSample = async () => {
    if (busy) return
    setError(null)
    setBusy(true)
    const result = await commands.createSampleProject()
    setBusy(false)
    if (result.status === 'error') {
      setError(result.error)
      return
    }
    await handleSelect(result.data)
    useUIStore.getState().setTourOpen(true)
  }

  return (
    <div className="flex min-h-screen flex-col justify-center bg-[color:var(--background)] p-8 text-[color:var(--foreground)]">
      <main className="mx-auto flex w-full max-w-xl flex-col gap-8">
        <header className="flex flex-col gap-2">
          <div
            aria-hidden="true"
            className="flex size-10 items-center justify-center rounded-lg bg-[color:var(--accent)] text-lg font-bold text-[color:var(--accent-foreground)]"
          >
            C
          </div>
          <h1 className="text-2xl font-bold tracking-tight">
            {t('welcome.title')}
          </h1>
          <p className="text-ui text-[color:var(--muted-foreground)]">
            {t('welcome.intro')}
          </p>
        </header>

        <section
          aria-label={t('welcome.actions')}
          className="flex flex-col gap-2"
        >
          <WelcomeAction
            testId="repo-picker-button"
            icon={FolderOpen}
            title={t('welcome.open.title')}
            body={t('welcome.open.body')}
            disabled={busy}
            onClick={() => void handlePickFolder()}
          />
          <WelcomeAction
            testId="welcome-new-project"
            icon={FolderPlus}
            title={t('welcome.create.title')}
            body={t('welcome.create.body')}
            disabled={busy}
            onClick={() => void handleNewProject()}
          />
          <WelcomeAction
            testId="welcome-sample"
            icon={Sparkles}
            title={t('welcome.sample.title')}
            body={t('welcome.sample.body')}
            disabled={busy}
            onClick={() => void handleSample()}
          />
          {cwdStatus === 'ok' && cwd !== null && (
            <button
              type="button"
              onClick={() => void handleSelect(cwd)}
              disabled={busy}
              data-testid="use-cwd-button"
              className="rounded-md px-3 py-2 text-start font-mono text-xs text-[color:var(--muted-foreground)] hover:bg-[color:var(--sidebar-accent)] hover:text-[color:var(--foreground)]"
            >
              {t('welcome.useCwd', { path: cwd })}
            </button>
          )}
          {error !== null ? (
            <ErrorNotice data-testid="welcome-error">
              {formatBdError(error)}
            </ErrorNotice>
          ) : null}
        </section>

        <section className="flex flex-col gap-2">
          <h2 className="text-2xs font-semibold tracking-wide text-[color:var(--muted-foreground)] uppercase">
            {t('beads.bootstrap.recentRepos')}
          </h2>
          {recentRepos.length === 0 ? (
            <p className="text-xs text-[color:var(--muted-foreground)]">
              {t('beads.bootstrap.noRecents')}
            </p>
          ) : (
            <ul className="flex flex-col">
              {recentRepos.map(path => (
                <li key={path}>
                  <button
                    type="button"
                    onClick={() => void handleSelect(path)}
                    disabled={busy}
                    data-testid={`recent-repo-${path}`}
                    className="w-full rounded-md px-3 py-2 text-start font-mono text-xs hover:bg-[color:var(--sidebar-accent)]"
                  >
                    {path}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
    </div>
  )
}

function WelcomeAction({
  testId,
  icon: Icon,
  title,
  body,
  disabled,
  onClick,
}: {
  testId: string
  icon: LucideIcon
  title: string
  body: string
  disabled: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      disabled={disabled}
      onClick={onClick}
      className="flex items-start gap-3 rounded-lg border border-[color:var(--border)] bg-[color:var(--card)] p-3 text-start hover:border-[color:var(--accent)] hover:bg-[color:var(--accent-subtle)] disabled:cursor-wait disabled:opacity-60"
    >
      <Icon
        aria-hidden="true"
        className="mt-0.5 size-5 shrink-0 text-[color:var(--accent-text)]"
        strokeWidth={1.75}
      />
      <span className="flex flex-col gap-0.5">
        <span className="text-ui font-semibold">{title}</span>
        <span className="text-xs text-[color:var(--muted-foreground)]">
          {body}
        </span>
      </span>
    </button>
  )
}
