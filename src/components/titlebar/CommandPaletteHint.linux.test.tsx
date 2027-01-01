import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@/test/test-utils'
import { CommandPaletteHint } from './TitleBarContent'

vi.mock('@/hooks/use-platform', () => ({ usePlatform: () => 'linux' }))

describe('CommandPaletteHint on Linux and Windows', () => {
  it('writes Ctrl instead of the ⌘ symbol', () => {
    render(<CommandPaletteHint />)
    expect(screen.getByTestId('titlebar-cmdk-hint')).toHaveTextContent('CtrlK')
  })
})
