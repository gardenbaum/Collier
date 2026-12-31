/**
 * AppToaster — the app's one toast renderer, themed like the app.
 * Mounted by MainWindow, and by App on the start screen (where
 * MainWindow is not), so toasts such as a deep-link error show there
 * too.
 */
import { Toaster } from 'sonner'
import { useTheme } from '@/hooks/use-theme'

export function AppToaster() {
  const { theme } = useTheme()
  return (
    <Toaster
      position="bottom-right"
      theme={theme === 'dark' ? 'dark' : theme === 'light' ? 'light' : 'system'}
      className="toaster group"
      toastOptions={{
        classNames: {
          toast:
            'group toast group-[.toaster]:bg-[color:var(--popover)] group-[.toaster]:backdrop-blur-xl group-[.toaster]:text-[color:var(--popover-foreground)] group-[.toaster]:border group-[.toaster]:border-[color:var(--border)] group-[.toaster]:shadow-lg',
          description: 'group-[.toast]:text-[color:var(--muted-foreground)]',
          actionButton:
            'group-[.toast]:bg-[color:var(--primary)] group-[.toast]:text-[color:var(--primary-foreground)]',
          cancelButton:
            'group-[.toast]:bg-[color:var(--muted)] group-[.toast]:text-[color:var(--muted-foreground)]',
        },
      }}
    />
  )
}
