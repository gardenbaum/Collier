/**
 * Overview of every keyboard shortcut (wave 2027 B2), opened with `?`
 * or from the command palette. The list comes from `SHORTCUTS`, the
 * keys are written for this platform (⌘ on macOS, Ctrl elsewhere).
 */
import { useTranslation } from 'react-i18next'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { useUIStore } from '@/store/ui-store'
import { SHORTCUT_GROUPS, SHORTCUTS } from '@/lib/shortcuts'
import { useFormatKeys } from '@/hooks/use-shortcut-label'

export function KeyboardShortcutsDialog() {
  const { t } = useTranslation()
  const open = useUIStore(state => state.shortcutsOpen)
  const format = useFormatKeys()
  return (
    <Dialog
      open={open}
      onOpenChange={next => useUIStore.getState().setShortcutsOpen(next)}
    >
      <DialogContent
        data-testid="shortcuts-dialog"
        className="max-h-[min(44rem,calc(100dvh-4rem))] overflow-y-auto sm:max-w-2xl"
      >
        <DialogHeader>
          <DialogTitle>{t('shortcuts.title')}</DialogTitle>
          <DialogDescription>{t('shortcuts.description')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
          {SHORTCUT_GROUPS.map(group => (
            <section
              key={group}
              aria-labelledby={`shortcuts-${group}`}
              className="flex flex-col gap-1"
            >
              <h3
                id={`shortcuts-${group}`}
                className="text-2xs font-semibold tracking-wide text-[color:var(--muted-foreground)] uppercase"
              >
                {t(`shortcuts.groups.${group}`)}
              </h3>
              <dl className="flex flex-col">
                {SHORTCUTS.filter(s => s.group === group).map(shortcut => (
                  <div
                    key={shortcut.id}
                    data-testid={`shortcut-${shortcut.id}`}
                    className="flex items-center justify-between gap-4 py-1 text-ui"
                  >
                    <dt>{t(shortcut.labelKey)}</dt>
                    <dd>
                      <kbd className="rounded-[var(--radius)] border border-[color:var(--border)] bg-[color:var(--secondary)] px-1.5 py-0.5 font-mono text-2xs whitespace-nowrap">
                        {format(shortcut.keys)}
                      </kbd>
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  )
}
