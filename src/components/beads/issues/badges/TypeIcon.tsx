import type { CSSProperties } from 'react'
import type { ComponentType } from 'react'
import type { LucideProps } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { IssueType } from '@/lib/bindings'
import { typeLabel } from '@/lib/issue-labels'
import {
  Activity,
  Atom,
  BookOpen,
  Bug,
  CircleDashed,
  Flag,
  FlaskConical,
  GitBranch,
  Lock,
  Mail,
  Mountain,
  Sparkles,
  SquareCheck,
  Wrench,
} from 'lucide-react'
import { palette } from '@/lib/design-tokens'

export interface TypeIconProps {
  /** One of the IssueType variants from bindings.ts. */
  type: IssueType
  /** Pixel size (width + height). Defaults to 14 — matches a row in the list view. */
  size?: number
}

// ponytail: the icon→type mapping lives in one place; `SquareCheck` is the
// modern Lucide name for the old `CheckSquare` (renamed in lucide v0.4xx
// and no longer shipped as a re-export in v1.18.0+). Mono only — the brand
// colour is reserved for destructive + P0 per AC-14.
const typeIcon: Readonly<Record<string, ComponentType<LucideProps>>> = {
  bug: Bug,
  feature: Sparkles,
  task: SquareCheck,
  epic: Mountain,
  chore: Wrench,
  decision: GitBranch,
  gate: Lock,
  spike: FlaskConical,
  story: BookOpen,
  milestone: Flag,
  molecule: Atom,
  message: Mail,
  event: Activity,
}

/**
 * Mono-toned Lucide icon that signals a Beads issue type, one per
 * IssueType variant. Renders inline by default with `aria-hidden`
 * (the icon is decorative — the `title` attribute on the wrapper provides
 * the accessible name for screen readers).
 *
 * Uses `data-testid="type-icon"` and `data-type={type}` for QA selectors.
 */
export function TypeIcon({ type, size = 14 }: TypeIconProps) {
  const { t } = useTranslation()
  const Icon = typeIcon[type] ?? CircleDashed

  const wrapperStyle: CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0,
    lineHeight: 1,
    color: palette.textPrimary,
  }

  return (
    <span
      data-testid="type-icon"
      data-type={type}
      title={typeLabel(t, type)}
      style={wrapperStyle}
    >
      <Icon size={size} aria-hidden="true" />
    </span>
  )
}
