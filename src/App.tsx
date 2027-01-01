/**
 * App — the root component.
 *
 * Bootstrap flow (in order):
 *   1. <BdNotInPath />     — blocking modal when `bd` is missing
 *   2. <RepoSelection />   — pick a repo; sets `repoPath` in the
 *                             workspace store (persisted to localStorage)
 *   3. <MainWindow />      — the full Beads UI (titlebar / left
 *                             sidebar / center content / right sidebar
 *                             + command palette / preferences / toaster)
 *
 * The watcher IPC is fired from MainWindow so the React-side
 * `useBeadsInvalidation` filter (which requires events to carry the
 * active `repo_path`) actually matches. The auto-updater dialog
 * fires 5s after mount; the menu-driven "Check for updates" path
 * uses the same `runUpdateCheck` function with `surfaceErrors: true`.
 */
import { useEffect, useRef } from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { check } from '@tauri-apps/plugin-updater'
import { relaunch } from '@tauri-apps/plugin-process'
import {
  ask,
  message,
  type MessageDialogOptions,
} from '@tauri-apps/plugin-dialog'
import { initializeCommandSystem } from './lib/commands'
import { buildAppMenu, setupMenuLanguageListener } from './lib/menu'
import { initializeLanguage } from './i18n/language-init'
import { useMcpContext, useMcpServerStartup } from './hooks/useMcpServer'
import { logger } from './lib/logger'
import { cleanupOldFiles } from './lib/recovery'
import { commands } from './lib/tauri-bindings'
import './App.css'
import { MainWindow } from './components/layout/MainWindow'
import { AppToaster } from './components/layout/AppToaster'
import { ThemeProvider } from './components/ThemeProvider'
import { ErrorBoundary } from './components/ErrorBoundary'
import { BdNotInPath, RepoSelection } from './features/bootstrap'
import { useSquareCornersEffect } from './hooks/useSquareCornersEffect'
import { useWorkspaceStore } from './store/workspace-store'
import { useIssueFilterStore } from './store/issue-filter-store'
import { useScrollPositionStore } from './store/scroll-position-store'
import { useIssueSortStore } from './store/issue-sort-store'
import { attachAreaMemory } from './store/area-store'
import { attachHistory } from './store/history-store'
import { attachSplitWorkspaces } from './store/split-view-store'
import { attachToWorkspaceStore } from './store/attach-to-workspace-store'
import { useDeepLinks } from './hooks/useDeepLinks'

/**
 * Run the Tauri updater flow. Lifted to a module-level function so
 * it can be called both by the 5s startup one-shot and by the
 * `menu.checkForUpdates` menu item.
 *
 * `surfaceErrors: true` makes a failed `check()` surface a
 * user-visible dialog (the menu-driven retry should not go
 * silent); the startup path passes `false` because a network
 * blip on cold launch shouldn't bother the user.
 */
async function runUpdateCheck(
  t: TFunction,
  surfaceErrors: boolean
): Promise<void> {
  let update
  try {
    update = await check()
  } catch (checkError) {
    logger.error(`Update check failed: ${String(checkError)}`)
    if (surfaceErrors) {
      await message(
        t('updater.checkErrorDescription', { error: String(checkError) }),
        {
          title: t('updater.checkErrorTitle'),
          kind: 'error',
        } satisfies MessageDialogOptions
      )
    }
    return
  }
  if (!update) {
    if (surfaceErrors) {
      await message(t('updater.upToDate'), {
        title: t('updater.upToDateTitle'),
        kind: 'info',
      })
    }
    return
  }
  logger.info(`Update available: ${update.version}`)

  const shouldUpdate = await ask(
    t('updater.prompt', { version: update.version }),
    {
      title: t('updater.promptTitle'),
      kind: 'info',
      okLabel: t('updater.install'),
      cancelLabel: t('updater.later'),
    }
  )
  if (!shouldUpdate) return

  try {
    await update.downloadAndInstall(event => {
      switch (event.event) {
        case 'Started':
          logger.info(`Downloading ${event.data.contentLength} bytes`)
          break
        case 'Progress':
          logger.info(`Downloaded: ${event.data.chunkLength} bytes`)
          break
        case 'Finished':
          logger.info('Download complete, installing...')
          break
      }
    })

    const shouldRestart = await ask(t('updater.restartPrompt'), {
      title: t('updater.restartTitle'),
      kind: 'info',
      okLabel: t('updater.restart'),
      cancelLabel: t('updater.later'),
    })
    if (shouldRestart) {
      await relaunch()
    }
  } catch (updateError) {
    logger.error(`Update installation failed: ${String(updateError)}`)
    await message(
      t('updater.errorDescription', { error: String(updateError) }),
      {
        title: t('updater.errorTitle'),
        kind: 'error',
      } satisfies MessageDialogOptions
    )
  }
}

function App() {
  useSquareCornersEffect()
  const { t } = useTranslation()
  const repoPath = useWorkspaceStore(s => s.repoPath)
  const setRepoPath = useWorkspaceStore(s => s.setRepoPath)
  // `collier://issue/<id>` links, on the start screen too.
  useDeepLinks()
  // Wave 2027 C7: the MCP server comes back on when it was on.
  useMcpServerStartup()
  useMcpContext()

  // M4: wire the per-workspace stores (filter, sort, scroll position)
  // to the workspace-store so a `switchWorkspace` / `setRepoPath`
  // call swaps the active filter / scroll offset to the new repo's
  // saved values. Idempotent — both `attach*` helpers replace any
  // previous subscription. Runs on mount only; we don't tear down
  // for the session lifetime.
  useEffect(() => {
    const u1 = attachToWorkspaceStore(useWorkspaceStore, useIssueFilterStore)
    const u2 = attachToWorkspaceStore(useWorkspaceStore, useScrollPositionStore)
    const u3 = attachToWorkspaceStore(useWorkspaceStore, useIssueSortStore)
    const u4 = attachAreaMemory()
    const u5 = attachHistory()
    const u6 = attachSplitWorkspaces()
    return () => {
      u6()
      u1()
      u2()
      u3()
      u4()
      u5()
    }
  }, [])

  // The startup effect reads `t` through a ref so the effect body
  // stays cheap to re-run if we ever need to (e.g. on language
  // change). The ref is updated in a tiny follow-up effect so the
  // React Compiler's "no ref writes during render" rule stays happy.
  const tRef = useRef(t)
  useEffect(() => {
    tRef.current = t
  }, [t])

  useEffect(() => {
    logger.info('🚀 Frontend application starting up')
    initializeCommandSystem()
    logger.debug('Command system initialized')

    const initLanguageAndMenu = async () => {
      try {
        const result = await commands.loadPreferences()
        const savedLanguage =
          result.status === 'ok' ? (result.data.language ?? null) : null
        await initializeLanguage(savedLanguage)
        await buildAppMenu()
        logger.debug('Application menu built')
        setupMenuLanguageListener()
      } catch (error) {
        logger.warn('Failed to initialize language or menu', { error })
      }
    }

    initLanguageAndMenu()

    cleanupOldFiles().catch(error => {
      logger.warn('Failed to cleanup old recovery files', { error })
    })

    logger.info('App environment', {
      isDev: import.meta.env.DEV,
      mode: import.meta.env.MODE,
    })

    // Auto-updater: probe the update server 5s after launch. The
    // timer is cleared on unmount; the App component lives for the
    // whole session, but the cleanup keeps Strict Mode and HMR from
    // stacking two concurrent checks.
    const updateTimer = setTimeout(() => {
      void runUpdateCheck(tRef.current, false)
    }, 5000)
    return () => clearTimeout(updateTimer)
  }, [])

  // Manual "Check for updates" trigger from the application menu.
  // The menu wiring is in `src/lib/menu.ts`; clicking the entry
  // dispatches a custom DOM event we listen for here. The event-based
  // bridge keeps the menu module free of React / i18n state.
  useEffect(() => {
    const handler = () => {
      void runUpdateCheck(t, true)
    }
    window.addEventListener('collier:menu-check-for-updates', handler)
    return () =>
      window.removeEventListener('collier:menu-check-for-updates', handler)
  }, [t])

  return (
    <ErrorBoundary>
      <ThemeProvider>
        {/*
          Bootstrap gate order:
            1. BdNotInPath — blocking modal; only stops the user when `bd` is
               actually missing (returns null from checkBdVersionCmd on success).
            2. RepoSelection — pick a repo. Stores the result in the workspace
               store so a restart lands the user back in the same workspace.
            3. MainWindow — the main UI.
        */}
        <BdNotInPath />
        {repoPath === null ? (
          <>
            <RepoSelection onSelect={setRepoPath} />
            {/* MainWindow brings its own; the start screen needs one
                for deep-link errors. */}
            <AppToaster />
          </>
        ) : (
          <MainWindow />
        )}
      </ThemeProvider>
    </ErrorBoundary>
  )
}

export default App
