/**
 * useDeepLinks — opens the issue of a `collier://issue/<id>` link in
 * the active workspace.
 *
 * Rust parks the id of the last link (`commands/deep_link.rs`) because
 * the webview may not be listening yet when the OS launches the app
 * with a URL. This hook takes it once on mount and again on every
 * `deep-link` event. It is mounted in the main window content, which
 * only renders with an open workspace, so a link that arrives before a
 * workspace is chosen waits until one is.
 */
import { useEffect } from 'react'
import { listen } from '@tauri-apps/api/event'
import { commands } from '@/lib/tauri-bindings'
import { logger } from '@/lib/logger'
import { useWorkspaceStore } from '@/store/workspace-store'

const DEEP_LINK_EVENT = 'deep-link'

export function useDeepLinks(): void {
  useEffect(() => {
    let isMounted = true
    let unlisten: (() => void) | undefined

    const openPending = async (): Promise<void> => {
      // Taking the link removes it in Rust: after unmount, leave it
      // for the next mount.
      if (!isMounted) return
      try {
        const id = await commands.takePendingDeepLink()
        if (id && isMounted) useWorkspaceStore.getState().openIssue(id)
      } catch (error) {
        logger.warn('Failed to read the pending deep link', { error })
      }
    }

    // Listen first, then drain: a link that lands between the two
    // would otherwise park its id and fire an event nobody hears.
    void listen(DEEP_LINK_EVENT, () => void openPending())
      .then(fn => {
        if (isMounted) unlisten = fn
        else fn()
      })
      .catch((error: unknown) => {
        logger.error(`Failed to setup ${DEEP_LINK_EVENT} listener`, { error })
      })
      .finally(() => void openPending())

    return () => {
      isMounted = false
      unlisten?.()
    }
  }, [])
}
