/**
 * issue-summary-styles — shared CSSProperties for the `IssueSummaryRow`
 * and `IssueSummarySkeleton` components, plus the per-view container /
 * heading / error chrome that `BlockedView` and `ReadyView` both use.
 *
 * Why this exists
 * ---------------
 * `BlockedView` and `ReadyView` were byte-identical apart from the
 * `bd blocked` / `bd ready` query, the heading copy, the empty-state
 * copy, and the `blocked-*` / `ready-*` testid prefix. The visual
 * chrome (container, heading, row, skeleton) was 100% identical and
 * got flagged by `bun run jscpd` as a 78-line clone pair plus four
 * secondary clones.
 *
 * This module hoists the shared style constants into a single source
 * of truth. Both views and both summary components import from here.
 *
 * See also
 *   - `./IssueSummaryRow` — the row markup, keyed on `testidPrefix`.
 *   - `./IssueSummarySkeleton` — the 3-row loading skeleton.
 */
import type { CSSProperties } from 'react'
import { palette, space, type } from '@/lib/design-tokens'

export const containerStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: space[3],
  padding: space[4],
  color: palette.textPrimary,
  fontFamily: type.fontFamily.sans,
}

export const headingStyle: CSSProperties = {
  fontSize: type.fontSize.xl,
  fontWeight: type.fontWeight.bold,
  lineHeight: type.lineHeight.tight,
  margin: 0,
}

export const rowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: space[3],
  padding: space[3],
  backgroundColor: palette.bg,
  borderTop: `1px solid ${palette.border}`,
  fontSize: type.fontSize.sm,
  lineHeight: type.lineHeight.normal,
}

export const titleStyle: CSSProperties = {
  fontWeight: type.fontWeight.medium,
  color: palette.textPrimary,
}

export const idStyle: CSSProperties = {
  fontFamily: 'ui-monospace, SFMono-Regular, monospace',
  fontSize: type.fontSize.xs,
  color: palette.textMuted,
  marginInlineStart: 'auto',
  // Room for most IDs whole; in a narrow view IssueIdText shortens
  // the prefix instead of wrapping onto a second line.
  maxWidth: '32ch',
  minWidth: '12ch',
  flexShrink: 1,
}

export const errorStyle: CSSProperties = {
  fontSize: type.fontSize.sm,
  color: palette.textPrimary,
  padding: space[4],
  backgroundColor: palette.bg,
  borderTop: `1px solid ${palette.border}`,
}

export const skeletonStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: space[3],
  padding: space[3],
  backgroundColor: palette.bg,
  borderTop: `1px solid ${palette.border}`,
}

export const skeletonBarStyle: CSSProperties = {
  height: 12,
  backgroundColor: palette.surfaceHigh,
}

// ponytail: M5 keyboard cursor indicator — matches the rest of the
// app's selected-row visual.
export const rowSelectedStyle: CSSProperties = {
  backgroundColor: palette.accentMuted,
  boxShadow: `inset 2px 0 0 0 ${palette.accent}`,
}
