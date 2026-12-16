import { MutationCache, QueryClient } from '@tanstack/react-query'
import { handleUnclearWrite } from '@/lib/write-outcome'

export const queryClient: QueryClient = new QueryClient({
  // A write with an unknown outcome reconciles its workspace instead
  // of being retried (C06).
  mutationCache: new MutationCache({
    onError: error => handleUnclearWrite(queryClient, error),
  }),
  defaultOptions: {
    queries: {
      // Don't refetch on window focus in desktop app
      refetchOnWindowFocus: false,
      // Retry failed requests 1 time
      retry: 1,
      // Cache data for 5 minutes
      staleTime: 1000 * 60 * 5,
      // Keep data in cache for 10 minutes
      gcTime: 1000 * 60 * 10,
    },
    mutations: {
      // Never retry writes: bd may have committed before the error
      // (timeout, unparsable output), so a retry can duplicate an
      // issue or a comment.
      retry: 0,
    },
  },
})
