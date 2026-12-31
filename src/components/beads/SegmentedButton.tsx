/**
 * SegmentedButton — one option of a small switch between modes of a
 * view (List / Board, This session / History / Since last visit).
 * One look for every such switch: 12 px text, the pressed option on
 * the accent tint, the others muted until hovered.
 */
import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'

export function SegmentedButton({
  pressed,
  onClick,
  testid,
  icon: Icon,
  children,
}: {
  pressed: boolean
  onClick: () => void
  testid: string
  icon?: LucideIcon
  children: ReactNode
}) {
  return (
    <button
      type="button"
      data-testid={testid}
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        'flex items-center gap-1 rounded-[var(--radius)] px-2 py-0.5 text-[12px]',
        pressed
          ? 'bg-[color:var(--accent)]/20 text-[color:var(--accent-text)]'
          : 'text-[color:var(--muted-foreground)] hover:bg-[color:var(--sidebar-accent)]'
      )}
    >
      {Icon ? <Icon className="size-3.5" aria-hidden="true" /> : null}
      {children}
    </button>
  )
}
