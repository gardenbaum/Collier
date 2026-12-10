import { render, screen } from '@testing-library/react'
import { describe, it, expect } from 'vitest'
import { palette } from '@/lib/design-tokens'
import { StatusDot } from './StatusDot'

describe('StatusDot', () => {
  it('in_progress uses accent purple', () => {
    render(<StatusDot status="in_progress" data-testid="sd" />)
    expect(screen.getByTestId('sd').style.backgroundColor).toBe(
      palette.statusInProgress
    )
  })

  it('blocked uses warning orange', () => {
    render(<StatusDot status="blocked" data-testid="sd" />)
    expect(screen.getByTestId('sd').style.backgroundColor).toBe(
      palette.statusBlocked
    )
  })

  it('closed uses muted mono', () => {
    render(<StatusDot status="closed" data-testid="sd" />)
    expect(screen.getByTestId('sd').style.backgroundColor).toBe(
      palette.statusClosed
    )
  })

  it('exposes aria-label', () => {
    render(<StatusDot status="open" />)
    expect(screen.getByLabelText('open')).toBeInTheDocument()
  })

  it('respects custom size', () => {
    render(<StatusDot status="open" size={12} data-testid="sd" />)
    const el = screen.getByTestId('sd')
    expect(el.style.width).toBe('12px')
    expect(el.style.height).toBe('12px')
  })
})
