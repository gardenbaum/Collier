/**
 * useDeepLinks — opens the target of `collier://issue/<id>` links
 * (see `@/lib/deep-link`).
 *
 * Rust parks the last link (`commands/deep_link.rs`) because the
 * webview may not be listening yet when the OS launches the app with a
 * URL. This hook takes it once on mount and again on every `deep-link`
 * event. It is mounted at the app root, so it also runs on the start
 * screen: a link that names its workspace opens it from there; a link
 * without one waits until a workspace is open.
 */
import { useEffect, useRef } from 'react'
import { listen } from '@tauri-apps/api/event'
import type { DeepLinkTarget } from '@/lib/bindings'
import { commands } from '@/lib/tauri-bindings'
import { logger } from '@/lib/logger'
import { openDeepLinkTarget } from '@/lib/deep-link'
import { useWorkspaceStore } from '@/store/workspace-store'

const DEEP_LINK_EVENT = 'deep-link'

export function useDeepLinks(): void {
  const repoPath = useWorkspaceStore(s => s.repoPath)
  // A link without a workspace that arrived on the start screen.
  const waiting = useRef<DeepLinkTarget | null>(null)

  useEffect(() => {
    let isMounted = true
    let unlisten: (() => void) | undefined

    const openPending = async (): Promise<void> => {
      // Taking the link removes it in Rust: after unmount, leave it
      // for the next mount.
      if (!isMounted) return
      try {
        const target = await commands.takePendingDeepLink()
        if (!target || !isMounted) return
        if (!(await openDeepLinkTarget(target))) waiting.current = target
      } catch (error) {
        logger.warn('Failed to open the pending deep link', { error })
      }
    }

    // Listen first, then drain: a link that lands between the two
    // would otherwise park its target and fire an event nobody hears.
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

  useEffect(() => {
    const target = waiting.current
    if (repoPath === null || target === null) return
    waiting.current = null
    useWorkspaceStore.getState().openIssue(target.issue_id)
  }, [repoPath])
}
