/** Styles of the dependency list in the issue detail. */

import type { CSSProperties } from 'react'
import { palette, radius, space, type } from '@/lib/design-tokens'
import {
  actionButtonStyle,
  buttonStyle,
  iconButtonStyle,
} from '@/lib/form-styles'

export const containerStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: space[3],
}

export const messageStyle: CSSProperties = {
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.sm,
  color: palette.textMuted,
  padding: space[2],
}

export const sectionStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: space[1],
}

export const sectionHeadingStyle: CSSProperties = {
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.xs,
  fontWeight: type.fontWeight.bold,
  textTransform: 'uppercase',
  letterSpacing: 0.4,
  color: palette.textMuted,
  margin: 0,
  padding: 0,
}

export const listStyle: CSSProperties = {
  listStyle: 'none',
  margin: 0,
  padding: 0,
  display: 'flex',
  flexDirection: 'column',
  gap: space[1],
}

export const rowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: space[1],
}

/** The whole row reads as a link to the issue, not as an input. */
export const targetButtonStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: space[2],
  flex: 1,
  minWidth: 0,
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.sm,
  color: palette.textPrimary,
  background: 'none',
  border: 'none',
  borderRadius: radius.sm,
  paddingInline: space[2],
  paddingBlock: space[1],
  cursor: 'pointer',
  textAlign: 'start',
}

export const rowIdStyle: CSSProperties = {
  fontFamily: type.fontFamily.mono,
  fontSize: type.fontSize.xs,
  color: palette.textMuted,
  flexShrink: 0,
}

export const rowTitleStyle: CSSProperties = {
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  minWidth: 0,
}

/** Quiet: the row is about the linked issue, not about removing it. */
export const removeButtonStyle: CSSProperties = {
  ...iconButtonStyle,
  color: palette.textMuted,
  backgroundColor: 'transparent',
  borderColor: 'transparent',
  borderRadius: radius.sm,
}

export const dividerStyle: CSSProperties = {
  border: 'none',
  borderTop: `1px solid ${palette.border}`,
  margin: 0,
}

export const addToggleStyle: CSSProperties = {
  ...buttonStyle,
  alignSelf: 'flex-start',
}

export const addFormStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: space[2],
  backgroundColor: palette.surface,
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: palette.borderStrong,
  padding: space[3],
}

export const addLabelStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: space[1],
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.xs,
  fontWeight: type.fontWeight.medium,
  textTransform: 'uppercase',
  letterSpacing: 0.4,
  color: palette.textMuted,
}

export const addActionsStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: space[2],
}

export const submitButtonStyle = actionButtonStyle

export const submitButtonDisabledStyle: CSSProperties = {
  ...actionButtonStyle,
  color: palette.textMuted,
  borderColor: palette.border,
  cursor: 'not-allowed',
}
