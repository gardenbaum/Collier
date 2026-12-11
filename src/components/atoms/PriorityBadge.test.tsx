import { render, screen } from '@testing-library/react'
import { describe, it, expect } from 'vitest'
import { palette } from '@/lib/design-tokens'
import { PriorityBadge } from './PriorityBadge'

describe('PriorityBadge', () => {
  it('P0 is danger red', () => {
    render(<PriorityBadge priority="P0" data-testid="pb" />)
    expect(screen.getByTestId('pb').style.color).toBe(palette.danger)
  })

  it('P1 is text-primary', () => {
    render(<PriorityBadge priority="P1" data-testid="pb" />)
    expect(screen.getByTestId('pb').style.color).toBe(palette.textPrimary)
  })

  it('P2 is text-secondary', () => {
    render(<PriorityBadge priority="P2" data-testid="pb" />)
    expect(screen.getByTestId('pb').style.color).toBe(palette.textSecondary)
  })

  it('uses the mono font family', () => {
    render(<PriorityBadge priority="P3" data-testid="pb" />)
    expect(screen.getByTestId('pb').style.fontFamily).toContain('SF Mono')
  })

  it('exposes aria-label', () => {
    render(<PriorityBadge priority="P0" />)
    expect(screen.getByLabelText('P0')).toBeInTheDocument()
  })
})
