import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { space, grid, radius, motion, palette } from './design-tokens'

// Read from disk: Vitest's CSS pipeline returns an empty string for `?raw`.
const themeCss = readFileSync(
  resolve(__dirname, '..', 'theme-variables.css'),
  'utf8'
)

describe('design-tokens', () => {
  describe('grid', () => {
    it('should have 8 columns', () => {
      expect(grid.columns).toBe(8)
    })
  })

  describe('space', () => {
    it('should have step of 4px (space[4] / space[1] === 4)', () => {
      // space is 0,1,2,3,4,6,8,12,16,24 in multiples of 4px
      // so space[4] should be 16 (4*4) and space[1] should be 4 (1*4)
      expect(space[4]).toBe(16)
      expect(space[1]).toBe(4)
      expect(space[4] / space[1]).toBe(4)
    })
  })
})

describe('design tokens — radius', () => {
  it('uses non-zero radii (macOS style)', () => {
    expect(radius.sm).toBe(6)
    expect(radius.md).toBe(8)
    expect(radius.lg).toBe(10)
    expect(radius.xl).toBe(12)
  })
})

describe('design tokens — motion', () => {
  it('defines standard easing', () => {
    expect(motion.easing.standard).toBe('cubic-bezier(0.2, 0, 0, 1)')
  })
  it('defines durations', () => {
    expect(motion.duration.fast).toBe(80)
    expect(motion.duration.sheet).toBe(280)
  })
})

// --- Theme resolution ----------------------------------------------------

type Rgba = [number, number, number, number]
type PaletteKey = keyof typeof palette
type Theme = 'dark' | 'light'

/** Custom properties declared directly in the first block for `selector`. */
function declarations(selector: string): Record<string, string> {
  const start = themeCss.indexOf(`${selector} {`)
  if (start === -1)
    throw new Error(`no ${selector} block in theme-variables.css`)
  const body = themeCss.slice(start, themeCss.indexOf('}', start))
  const vars: Record<string, string> = {}
  for (const m of body.matchAll(/(--[\w-]+):\s*([^;]+);/g)) {
    vars[m[1] as string] = (m[2] as string).trim()
  }
  return vars
}

const darkVars = declarations(':root,\n.dark')
// `.light` sits on <html>, which also matches `:root`, so it inherits every
// variable it does not override.
const themeVars: Record<Theme, Record<string, string>> = {
  dark: darkVars,
  light: { ...darkVars, ...declarations('.light') },
}

function parseColor(value: string): Rgba {
  const hex = /^#([0-9a-f]{6})$/i.exec(value)
  if (hex) {
    const n = parseInt(hex[1] as string, 16)
    return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff, 1]
  }
  const rgba = /^rgba?\(([^)]+)\)$/.exec(value)
  if (rgba) {
    const [r, g, b, a = 1] = (rgba[1] as string).split(',').map(Number)
    return [r as number, g as number, b as number, a]
  }
  throw new Error(`unsupported colour ${value}`)
}

/** Resolves a palette token (`var(--x)`) to an opaque colour for `theme`. */
function tokenColor(key: PaletteKey, theme: Theme): Rgba {
  const name = /^var\((--[\w-]+)\)$/.exec(palette[key])?.[1]
  const value = name ? themeVars[theme][name] : undefined
  if (!value) throw new Error(`${key} has no value in the ${theme} theme`)
  return parseColor(value)
}

/** Alpha-composites `top` over the opaque colour `under`. */
function over([tr, tg, tb, a]: Rgba, [ur, ug, ub]: Rgba): Rgba {
  const mix = (t: number, u: number) => t * a + u * (1 - a)
  return [mix(tr, ur), mix(tg, ug), mix(tb, ub), 1]
}

function luminance([r, g, b]: Rgba): number {
  const lin = (c: number) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

function contrast(a: Rgba, b: Rgba): number {
  const la = luminance(a)
  const lb = luminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

const themes: Theme[] = ['dark', 'light']

describe('design tokens — palette', () => {
  it.each(themes)('resolves every palette token in the %s theme', theme => {
    for (const key of Object.keys(palette) as PaletteKey[]) {
      expect(() => tokenColor(key, theme), key).not.toThrow()
    }
  })

  const textTokens: PaletteKey[] = [
    'textPrimary',
    'textSecondary',
    'textMuted',
    'textDisabled',
    'accentText',
    'danger',
    'warning',
  ]
  const surfaces: PaletteKey[] = ['bg', 'surface', 'surfaceAlt']

  it.each(themes)(
    'keeps every text token ≥ 4.5:1 on every surface (%s)',
    theme => {
      for (const surface of surfaces) {
        const bg = tokenColor(surface, theme)
        for (const text of textTokens) {
          const ratio = contrast(tokenColor(text, theme), bg)
          expect(ratio, `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5)
        }
      }
    }
  )

  it.each(themes)(
    'keeps row text ≥ 4.5:1 on the selected-row tint (%s)',
    theme => {
      const selected = over(
        tokenColor('accentMuted', theme),
        tokenColor('bg', theme)
      )
      for (const text of textTokens) {
        const ratio = contrast(tokenColor(text, theme), selected)
        expect(ratio, `${text} on selected row`).toBeGreaterThanOrEqual(4.5)
      }
    }
  )

  it.each(themes)(
    'keeps the blocked-by pill text ≥ 4.5:1 on its tint (%s)',
    theme => {
      const pill = over(
        tokenColor('warningMuted', theme),
        tokenColor('bg', theme)
      )
      expect(
        contrast(tokenColor('statusBlocked', theme), pill)
      ).toBeGreaterThanOrEqual(4.5)
    }
  )

  // Active sidebar / preferences nav item:
  // `text-[color:var(--accent-text)]` on `bg-[color:var(--accent)]/20`.
  it.each(themes)(
    'keeps the active nav item ≥ 4.5:1 on its accent tint (%s)',
    theme => {
      const [r, g, b] = tokenColor('accent', theme)
      for (const surface of ['bg', 'surface'] as PaletteKey[]) {
        const tint = over([r, g, b, 0.2], tokenColor(surface, theme))
        expect(
          contrast(tokenColor('accentText', theme), tint),
          `accentText on accent/20 over ${surface}`
        ).toBeGreaterThanOrEqual(4.5)
      }
    }
  )

  // Status colours fill dots and bars and colour the large (32px) counts
  // on the status overview cards: WCAG 1.4.11 / large text → 3:1.
  it.each(themes)(
    'keeps the accent and every status colour ≥ 3:1 on bg and surface (%s)',
    theme => {
      for (const surface of ['bg', 'surface'] as PaletteKey[]) {
        const bg = tokenColor(surface, theme)
        for (const key of [
          'accent',
          'statusOpen',
          'statusInProgress',
          'statusBlocked',
          'statusDeferred',
          'statusClosed',
          'success',
        ] as PaletteKey[]) {
          expect(
            contrast(tokenColor(key, theme), bg),
            `${key} on ${surface}`
          ).toBeGreaterThanOrEqual(3)
        }
      }
    }
  )
})
