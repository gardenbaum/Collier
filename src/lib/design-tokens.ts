/**
 * Design tokens — Dark Dev-Power / Linear-Raycast.
 *
 * Every `palette` colour is a `var(--…)` reference into
 * `src/theme-variables.css`, which defines each variable for both the
 * dark (`:root, .dark`) and the light (`.light`) theme. Inline styles
 * that use `palette.*` therefore follow the active theme at runtime;
 * never put a literal hex/rgb colour into an inline style.
 * `design-tokens.test.ts` checks that every variable exists in both
 * themes and that the text/surface pairs meet WCAG AA (4.5:1).
 */

export const palette = {
  // Surface scale
  bg: 'var(--background)',
  surface: 'var(--card)',
  surfaceAlt: 'var(--secondary)',
  /** Tracks, skeleton bars — a filled shape one step above `surfaceAlt`. */
  surfaceHigh: 'var(--surface-high)',
  /** Translucent sheet behind the issue detail drawer. */
  drawer: 'var(--drawer)',
  /** Faint fill for chips / pills (labels, dependency counts). */
  chip: 'var(--chip)',
  /** Hairline dividers between rows and sections. */
  border: 'var(--border)',
  /** Control outlines (inputs, buttons, cards). */
  borderStrong: 'var(--border-strong)',

  // Text scale — each is ≥ 4.5:1 on bg / surface / surfaceAlt in both themes
  textPrimary: 'var(--foreground)',
  textSecondary: 'var(--text-secondary)',
  textMuted: 'var(--muted-foreground)',
  textDisabled: 'var(--text-disabled)',

  // Brand
  /** Fills, indicators, focus/selection bars (non-text, ≥ 3:1). */
  accent: 'var(--primary)',
  /** Accent for text, icons and outlines on a surface (≥ 4.5:1). */
  accentText: 'var(--accent-text)',
  /** Selected-row / active-chip tint. */
  accentMuted: 'var(--accent-muted)',
  /** Hover / keyboard-focus row tint. */
  accentSubtle: 'var(--accent-subtle)',

  // Semantic
  success: 'var(--success)',
  warning: 'var(--warning)',
  warningMuted: 'var(--warning-muted)',
  warningBorder: 'var(--warning-border)',
  danger: 'var(--danger)',

  // Status (issue pipeline)
  statusOpen: 'var(--muted-foreground)',
  statusInProgress: 'var(--primary)',
  statusBlocked: 'var(--warning)',
  statusClosed: 'var(--status-closed)',
  statusDeferred: 'var(--status-deferred)',
} as const

export const space = {
  0: 0,
  1: 4,
  2: 8,
  3: 12,
  4: 16,
  6: 24,
  8: 32,
  12: 48,
  16: 64,
  24: 96,
} as const

export const grid = {
  columns: 8,
  base: 4,
  gutter: 16,
} as const

export const type = {
  // ponytail: SF Pro takes precedence over Inter because macOS users see
  // the native system font (SF Pro) before the fallback (Inter) kicks in.
  // Do not reorder — Linux/Windows users still get Inter, Apple users get
  // the system font (better hinting + variable axes).
  fontFamily: {
    sans: '-apple-system, "SF Pro Display", "Inter", system-ui, sans-serif',
    mono: '"SF Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
  },
  fontWeight: { regular: 400, medium: 500, semibold: 600, bold: 700 },
  fontSize: {
    xs: 11,
    sm: 12,
    base: 13,
    md: 14,
    lg: 16,
    xl: 20,
    '2xl': 28,
    '3xl': 40,
  },
  lineHeight: { tight: 1.2, normal: 1.5, loose: 1.7 },
  letterSpacing: {
    tight: '-0.01em',
    normal: '0',
    wide: '0.04em',
    caps: '0.08em',
  },
} as const

export const radius = {
  xs: 4,
  sm: 6,
  md: 8,
  lg: 10,
  xl: 12,
  '2xl': 16,
  full: 9999,
} as const

export const motion = {
  duration: { fast: 80, normal: 140, slow: 220, sheet: 280 },
  easing: {
    standard: 'cubic-bezier(0.2, 0, 0, 1)',
    decel: 'cubic-bezier(0, 0, 0.2, 1)',
    accel: 'cubic-bezier(0.4, 0, 1, 1)',
  },
} as const
