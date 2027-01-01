import { describe, it, expect } from 'vitest'
import { cn } from './utils'

describe('cn', () => {
  it('lets a type-scale size replace another size, not a text colour', () => {
    expect(cn('text-sm text-[color:var(--x)]', 'text-ui')).toBe(
      'text-[color:var(--x)] text-ui'
    )
    expect(cn('text-xs', 'text-2xs')).toBe('text-2xs')
    expect(cn('text-3xs', 'text-sm')).toBe('text-sm')
  })
})
