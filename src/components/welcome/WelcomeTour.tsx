/**
 * Short welcome tour (wave 2027 B6): four cards on the areas, the
 * command palette, the issue detail and the keyboard. Opens after the
 * sample project and from the palette («Welcome tour»); never on its
 * own, so it does not stand in anyone's way.
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Command, Keyboard, LayoutGrid, PanelRight } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { useUIStore } from '@/store/ui-store'
import { useShortcutLabel } from '@/hooks/use-shortcut-label'

interface Step {
  id: 'areas' | 'palette' | 'detail' | 'keys'
  icon: LucideIcon
  /** Shortcut shown in the card's text as {{keys}}. */
  shortcut: string
}

const STEPS: [Step, ...Step[]] = [
  { id: 'areas', icon: LayoutGrid, shortcut: 'areas' },
  { id: 'palette', icon: Command, shortcut: 'palette' },
  { id: 'detail', icon: PanelRight, shortcut: 'pin' },
  { id: 'keys', icon: Keyboard, shortcut: 'shortcuts' },
]

function StepBody({ step }: { step: Step }) {
  const { t } = useTranslation()
  const keys = useShortcutLabel(step.shortcut)
  const Icon = step.icon
  return (
    <div className="flex items-start gap-4 py-2">
      <div className="flex size-12 shrink-0 items-center justify-center rounded-lg bg-[color:var(--accent-muted)] text-[color:var(--accent-text)]">
        <Icon aria-hidden="true" className="size-6" strokeWidth={1.5} />
      </div>
      <div className="flex flex-col gap-1">
        <h3 className="text-ui font-semibold">
          {t(`tour.steps.${step.id}.title`)}
        </h3>
        <p className="text-ui text-[color:var(--muted-foreground)]">
          {t(`tour.steps.${step.id}.body`, { keys })}
        </p>
      </div>
    </div>
  )
}

export function WelcomeTour() {
  const { t } = useTranslation()
  const open = useUIStore(state => state.tourOpen)
  const [index, setIndex] = useState(0)
  const step = STEPS[index] ?? STEPS[0]
  const last = index === STEPS.length - 1
  const close = () => {
    useUIStore.getState().setTourOpen(false)
    setIndex(0)
  }
  return (
    <Dialog open={open} onOpenChange={next => (next ? undefined : close())}>
      <DialogContent data-testid="welcome-tour" className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('tour.title')}</DialogTitle>
          <DialogDescription>
            {t('tour.progress', { step: index + 1, total: STEPS.length })}
          </DialogDescription>
        </DialogHeader>
        <StepBody step={step} />
        <DialogFooter className="items-center gap-2 sm:justify-between">
          <div aria-hidden="true" className="flex gap-1.5">
            {STEPS.map((s, i) => (
              <span
                key={s.id}
                className={`size-1.5 rounded-full ${i === index ? 'bg-[color:var(--accent-text)]' : 'bg-[color:var(--border-strong)]'}`}
              />
            ))}
          </div>
          <div className="flex gap-2">
            {index > 0 ? (
              <Button
                size="sm"
                variant="outline"
                data-testid="tour-back"
                onClick={() => setIndex(index - 1)}
              >
                {t('tour.back')}
              </Button>
            ) : (
              <Button
                size="sm"
                variant="ghost"
                data-testid="tour-skip"
                onClick={close}
              >
                {t('tour.skip')}
              </Button>
            )}
            <Button
              size="sm"
              data-testid="tour-next"
              onClick={() => (last ? close() : setIndex(index + 1))}
            >
              {last ? t('tour.done') : t('tour.next')}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
