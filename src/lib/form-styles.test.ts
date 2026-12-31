import { describe, it, expect } from 'vitest'
import {
  inputStyle,
  selectStyle,
  textareaStyle,
  buttonStyle,
  actionButtonStyle,
  primaryButtonStyle,
  buttonDisabledStyle,
  iconButtonStyle,
  viewContainerStyle,
  errorBoxStyle,
} from './form-styles'
import { palette, space, type } from './design-tokens'

/**
 * Snapshot tests for the shared form / button style objects.
 *
 * These are deliberately key-by-key assertions rather than
 * `toMatchInlineSnapshot` so a single style change shows up as a
 * named failure in CI rather than a wall of diff. The point is to
 * pin the *contract* — if you intentionally tweak, say,
 * `buttonStyle.paddingBlock`, the diff is readable and reviewable.
 *
 * The comment on each `expect` documents *why* a given key holds
 * the value it does, so future maintainers know which downstream
 * caller to check before changing a token.
 */
describe('form-styles', () => {
  describe('inputStyle (monospace text input)', () => {
    it('uses the monospace font stack for IDs / paths / numerics', () => {
      expect(inputStyle.fontFamily).toBe(
        'ui-monospace, SFMono-Regular, monospace'
      )
    })

    it('shares the form-field baseline (sans + sm + bg bg + borderStrong border + space[2])', () => {
      expect(inputStyle.fontSize).toBe(type.fontSize.sm)
      expect(inputStyle.color).toBe(palette.textPrimary)
      expect(inputStyle.backgroundColor).toBe(palette.bg)
      expect(inputStyle.borderWidth).toBe(1)
      expect(inputStyle.borderStyle).toBe('solid')
      expect(inputStyle.borderColor).toBe(palette.borderStrong)
      expect(inputStyle.paddingInline).toBe(space[2])
      expect(inputStyle.paddingBlock).toBe(space[2])
      expect(inputStyle.outline).toBe('none')
    })
  })

  describe('selectStyle (sans dropdown)', () => {
    it('matches the form-field baseline without the monospace override', () => {
      expect(selectStyle.fontFamily).toBe(type.fontFamily.sans)
      expect(selectStyle.backgroundColor).toBe(palette.bg)
      expect(selectStyle.borderColor).toBe(palette.borderStrong)
      expect(selectStyle.paddingInline).toBe(space[2])
      expect(selectStyle.paddingBlock).toBe(space[2])
      expect(selectStyle.outline).toBe('none')
    })
  })

  describe('textareaStyle (block-level multi-line textarea)', () => {
    it('inherits the form-field baseline', () => {
      expect(textareaStyle.fontFamily).toBe(type.fontFamily.sans)
      expect(textareaStyle.fontSize).toBe(type.fontSize.sm)
      expect(textareaStyle.backgroundColor).toBe(palette.bg)
      expect(textareaStyle.borderColor).toBe(palette.borderStrong)
    })

    it('is resizable vertically only (no horizontal drag)', () => {
      expect(textareaStyle.resize).toBe('vertical')
    })

    it('fills its container with a 96px minimum height', () => {
      expect(textareaStyle.width).toBe('100%')
      expect(textareaStyle.minHeight).toBe(96)
    })

    it('uses border-box so padding does not push past 100% width', () => {
      expect(textareaStyle.boxSizing).toBe('border-box')
    })
  })

  describe('buttonStyle (standard form button)', () => {
    it('uses the sans / sm / medium / textPrimary text on surface bg pattern', () => {
      expect(buttonStyle.fontFamily).toBe(type.fontFamily.sans)
      expect(buttonStyle.fontSize).toBe(type.fontSize.sm)
      expect(buttonStyle.fontWeight).toBe(type.fontWeight.medium)
      expect(buttonStyle.color).toBe(palette.textPrimary)
      expect(buttonStyle.backgroundColor).toBe(palette.surface)
    })

    it('uses the default borderStrong border + space[3] / space[2] padding', () => {
      expect(buttonStyle.borderWidth).toBe(1)
      expect(buttonStyle.borderStyle).toBe('solid')
      expect(buttonStyle.borderColor).toBe(palette.borderStrong)
      expect(buttonStyle.paddingInline).toBe(space[3])
      expect(buttonStyle.paddingBlock).toBe(space[2])
    })

    it('shows the pointer cursor so it reads as interactive', () => {
      expect(buttonStyle.cursor).toBe('pointer')
    })
  })

  describe('actionButtonStyle (compact variant for form action rows)', () => {
    it('matches buttonStyle except for a tighter vertical padding', () => {
      expect(actionButtonStyle.fontFamily).toBe(type.fontFamily.sans)
      expect(actionButtonStyle.fontSize).toBe(type.fontSize.sm)
      expect(actionButtonStyle.fontWeight).toBe(type.fontWeight.medium)
      expect(actionButtonStyle.color).toBe(palette.textPrimary)
      expect(actionButtonStyle.backgroundColor).toBe(palette.surface)
      expect(actionButtonStyle.borderColor).toBe(palette.borderStrong)
      expect(actionButtonStyle.cursor).toBe('pointer')
    })

    it('tightens paddingBlock from space[2] to space[1]', () => {
      expect(actionButtonStyle.paddingInline).toBe(space[3])
      expect(actionButtonStyle.paddingBlock).toBe(space[1])
    })
  })

  describe('primaryButtonStyle (wide variant for primary form actions)', () => {
    it('matches buttonStyle except for a wider horizontal padding', () => {
      expect(primaryButtonStyle.fontFamily).toBe(type.fontFamily.sans)
      expect(primaryButtonStyle.fontSize).toBe(type.fontSize.sm)
      expect(primaryButtonStyle.fontWeight).toBe(type.fontWeight.medium)
      expect(primaryButtonStyle.color).toBe(palette.textPrimary)
      expect(primaryButtonStyle.backgroundColor).toBe(palette.surface)
      expect(primaryButtonStyle.cursor).toBe('pointer')
    })

    it('widens paddingInline from space[3] to space[4]', () => {
      expect(primaryButtonStyle.paddingInline).toBe(space[4])
      expect(primaryButtonStyle.paddingBlock).toBe(space[2])
    })

    it('keeps the default borderStrong border so a textPrimary override reads as a highlight', () => {
      expect(primaryButtonStyle.borderColor).toBe(palette.borderStrong)
    })
  })

  describe('buttonDisabledStyle', () => {
    it('keeps the same dimensions as buttonStyle (no layout shift on disable)', () => {
      expect(buttonDisabledStyle.fontFamily).toBe(type.fontFamily.sans)
      expect(buttonDisabledStyle.fontSize).toBe(type.fontSize.sm)
      expect(buttonDisabledStyle.fontWeight).toBe(type.fontWeight.medium)
      expect(buttonDisabledStyle.backgroundColor).toBe(palette.surface)
      expect(buttonDisabledStyle.paddingInline).toBe(space[3])
      expect(buttonDisabledStyle.paddingBlock).toBe(space[2])
    })

    it('dims the text and border with textMuted / border', () => {
      expect(buttonDisabledStyle.color).toBe(palette.textMuted)
      expect(buttonDisabledStyle.borderColor).toBe(palette.border)
    })

    it('flips the cursor to not-allowed', () => {
      expect(buttonDisabledStyle.cursor).toBe('not-allowed')
    })
  })

  describe('iconButtonStyle (24×24 dismiss / remove)', () => {
    it('is an inline-flex square of exactly 24×24', () => {
      expect(iconButtonStyle.display).toBe('inline-flex')
      expect(iconButtonStyle.alignItems).toBe('center')
      expect(iconButtonStyle.justifyContent).toBe('center')
      expect(iconButtonStyle.width).toBe(24)
      expect(iconButtonStyle.height).toBe(24)
    })

    it('zeroes padding + margin so the glyph centres inside the 24×24 box', () => {
      expect(iconButtonStyle.padding).toBe(0)
      expect(iconButtonStyle.margin).toBe(0)
      expect(iconButtonStyle.lineHeight).toBe(1)
    })

    it('uses the same textPrimary/surface/borderStrong palette as buttonStyle for visual consistency', () => {
      expect(iconButtonStyle.color).toBe(palette.textPrimary)
      expect(iconButtonStyle.backgroundColor).toBe(palette.surface)
      expect(iconButtonStyle.borderWidth).toBe(1)
      expect(iconButtonStyle.borderStyle).toBe('solid')
      expect(iconButtonStyle.borderColor).toBe(palette.borderStrong)
    })

    it('shows the pointer cursor', () => {
      expect(iconButtonStyle.cursor).toBe('pointer')
    })
  })

  describe('viewContainerStyle (full-window view container)', () => {
    it('is a flex column that fills its parent slot', () => {
      expect(viewContainerStyle.display).toBe('flex')
      expect(viewContainerStyle.flexDirection).toBe('column')
      expect(viewContainerStyle.flex).toBe(1)
      expect(viewContainerStyle.minHeight).toBe(0)
    })

    it('uses the sans / textPrimary on palette.bg surface', () => {
      expect(viewContainerStyle.fontFamily).toBe(type.fontFamily.sans)
      expect(viewContainerStyle.color).toBe(palette.textPrimary)
      expect(viewContainerStyle.backgroundColor).toBe(palette.bg)
    })
  })

  describe('errorBoxStyle (inline error strip)', () => {
    it('is xs sans text on surface with a borderStrong border', () => {
      expect(errorBoxStyle.fontFamily).toBe(type.fontFamily.sans)
      expect(errorBoxStyle.fontSize).toBe(type.fontSize.xs)
      expect(errorBoxStyle.color).toBe(palette.textPrimary)
      expect(errorBoxStyle.backgroundColor).toBe(palette.surface)
      expect(errorBoxStyle.borderWidth).toBe(1)
      expect(errorBoxStyle.borderStyle).toBe('solid')
      expect(errorBoxStyle.borderColor).toBe(palette.borderStrong)
    })

    it('pads space[3] inline and space[2] block', () => {
      expect(errorBoxStyle.paddingInline).toBe(space[3])
      expect(errorBoxStyle.paddingBlock).toBe(space[2])
    })
  })
})
