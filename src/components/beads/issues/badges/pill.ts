/** Shared pill geometry of the row and header badges. */
import type { CSSProperties } from 'react'
import { radius, space, type } from '@/lib/design-tokens'

export const pillBase: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  height: 20,
  paddingInline: space[2],
  borderRadius: radius.sm,
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.xs,
  fontWeight: type.fontWeight.medium,
  lineHeight: type.lineHeight.tight,
  whiteSpace: 'nowrap',
}
