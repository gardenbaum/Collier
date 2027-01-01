import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Settings, Palette, Zap, Bot, Keyboard } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog'
import { useUIStore } from '@/store/ui-store'
import { GeneralPane } from './panes/GeneralPane'
import { AppearancePane } from './panes/AppearancePane'
import { AdvancedPane } from './panes/AdvancedPane'
import { AgentsPane } from './panes/AgentsPane'
import { KeyboardPane } from './panes/KeyboardPane'
import { cn } from '@/lib/utils'

type Pane = 'general' | 'appearance' | 'agents' | 'keyboard' | 'advanced'

const nav: { id: Pane; icon: typeof Settings; labelKey: string }[] = [
  { id: 'general', icon: Settings, labelKey: 'preferences.general' },
  { id: 'appearance', icon: Palette, labelKey: 'preferences.appearance' },
  { id: 'agents', icon: Bot, labelKey: 'preferences.agents' },
  { id: 'keyboard', icon: Keyboard, labelKey: 'preferences.keyboard' },
  { id: 'advanced', icon: Zap, labelKey: 'preferences.advanced' },
]

export function PreferencesDialog() {
  const { t } = useTranslation()
  const [pane, setPane] = useState<Pane>('general')
  const open = useUIStore(s => s.preferencesOpen)
  const setOpen = useUIStore(s => s.setPreferencesOpen)

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="overflow-hidden p-0 md:max-h-[600px] md:max-w-[860px] bg-[color:var(--popover)] backdrop-blur-xl">
        <DialogTitle className="sr-only">{t('preferences.title')}</DialogTitle>
        <DialogDescription className="sr-only">
          {t('preferences.description')}
        </DialogDescription>
        <div className="flex h-[min(600px,calc(100dvh-2rem))]">
          <nav
            aria-label={t('preferences.navigation')}
            className="flex w-44 shrink-0 flex-col gap-0.5 border-r border-[color:var(--border)] bg-[color:var(--background)] p-2"
          >
            {nav.map(n => {
              const Icon = n.icon
              const active = pane === n.id
              return (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => setPane(n.id)}
                  aria-current={active ? 'page' : undefined}
                  data-testid={`prefs-nav-${n.id}`}
                  className={cn(
                    'flex h-8 w-full items-center gap-2 rounded-[var(--radius)] px-2 text-start text-ui transition-colors',
                    active
                      ? 'bg-[color:var(--accent)]/20 text-[color:var(--accent-text)]'
                      : 'text-[color:var(--muted-foreground)] hover:bg-[color:var(--secondary)] hover:text-[color:var(--foreground)]'
                  )}
                >
                  <Icon className="size-4 shrink-0" aria-hidden="true" />
                  <span className="truncate">{t(n.labelKey)}</span>
                </button>
              )
            })}
          </nav>
          <div className="min-w-0 flex-1 overflow-y-auto">
            <header className="flex h-10 items-center px-4 border-b border-[color:var(--border)]">
              <h2 className="text-ui font-semibold text-[color:var(--foreground)]">
                {t(`preferences.${pane}`)}
              </h2>
            </header>
            <div className="p-4">
              {pane === 'general' && <GeneralPane />}
              {pane === 'appearance' && <AppearancePane />}
              {pane === 'agents' && <AgentsPane />}
              {pane === 'keyboard' && <KeyboardPane />}
              {pane === 'advanced' && <AdvancedPane />}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
