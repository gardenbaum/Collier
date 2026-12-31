import type { CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import type { IssueType } from '@/lib/bindings'
import { typeLabel } from '@/lib/issue-labels'
import { TypeGlyph } from './TypeGlyph'
import { palette } from '@/lib/design-tokens'

export interface TypeIconProps {
  /** One of the IssueType variants from bindings.ts. */
  type: IssueType
  /** Pixel size (width + height). Defaults to 14 — matches a row in the list view. */
  size?: number
  /** Show the type name beside the icon (the list's Type column). */
  withLabel?: boolean
}

/**
 * Mono-toned Lucide icon that signals a Beads issue type, one per
 * IssueType variant. Alone, the wrapper is an image named after the
 * type (`role="img"`, `aria-label`) with the name as its tooltip; with
 * `withLabel` the name is shown as text and the icon is decorative.
 *
 * Uses `data-testid="type-icon"` and `data-type={type}` for QA selectors.
 */
export function TypeIcon({
  type,
  size = 14,
  withLabel = false,
}: TypeIconProps) {
  const { t } = useTranslation()

  const wrapperStyle: CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: withLabel ? 6 : 0,
    lineHeight: 1,
    minWidth: 0,
    maxWidth: '100%',
    color: palette.textPrimary,
  }
  const label = typeLabel(t, type)

  return (
    <span
      data-testid="type-icon"
      data-type={type}
      title={label}
      role={withLabel ? undefined : 'img'}
      aria-label={withLabel ? undefined : label}
      style={wrapperStyle}
    >
      <TypeGlyph
        type={type}
        size={size}
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      />
      {withLabel ? <span style={labelStyle}>{label}</span> : null}
    </span>
  )
}

const labelStyle: CSSProperties = {
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  minWidth: 0,
}
