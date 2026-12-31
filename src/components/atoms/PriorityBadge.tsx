import type { CSSProperties } from 'react'
import type { IssuePriority } from '@/lib/tauri-bindings'
import { palette } from '@/lib/design-tokens'

const colorByPriority: Record<IssuePriority, string> = {
  0: palette.danger,
  1: palette.textPrimary,
  2: palette.textSecondary,
  3: palette.textMuted,
  4: palette.textDisabled,
}

export interface PriorityBadgeProps {
  priority: IssuePriority
  className?: string
  'data-testid'?: string
}

const style: CSSProperties = {
  fontFamily: '"SF Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
  fontSize: 10,
  fontWeight: 600,
  letterSpacing: '0.04em',
  userSelect: 'none',
}

export function PriorityBadge({
  priority,
  className,
  ...rest
}: PriorityBadgeProps) {
  const label = `P${priority}`
  return (
    <span
      style={{ ...style, color: colorByPriority[priority] }}
      aria-label={label}
      className={className}
      {...rest}
    >
      {label}
    </span>
  )
}
