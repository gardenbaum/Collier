import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { logger } from '@/lib/logger'

/**
 * Window-focus safety net: broad `['beads']` invalidation whenever
 * the main window regains focus.
 *
 * External editors, sibling shells and sync hooks can change the
 * `.beads/` database while Collier is in the background; the
 * targeted per-issue patches from `useBeadsRealtimeSync` cover the
 * visible-window case, the focus refetch covers everything else.
 *
 * The refetch is silent. Background refreshes (focus, file
 * watcher) are not user actions, so they must not raise a toast;
 * the refreshed rows are the feedback.
 */
export function useBeadsInvalidation(): void {
  // queryClient is the singleton provided by QueryClientProvider; it is
  // stable for the provider's lifetime, so capturing it in the effect
  // closure is safe.
  const queryClient = useQueryClient()

  useEffect(() => {
    const handleFocus = () => {
      logger.debug('window focus — invalidating beads queries')
      queryClient.invalidateQueries({ queryKey: ['beads'] })
    }
    window.addEventListener('focus', handleFocus)
    return () => window.removeEventListener('focus', handleFocus)
  }, [queryClient])
}
