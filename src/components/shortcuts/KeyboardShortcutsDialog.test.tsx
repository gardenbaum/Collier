import { describe, it, expect, beforeEach } from 'vitest'
import { act, screen } from '@testing-library/react'
import { render } from '@/test/test-utils'
import { axeViolations } from '@/test/axe'
import { useUIStore } from '@/store/ui-store'
import { __resetPlatformCache } from '@/hooks/use-platform'
import { KeyboardShortcutsDialog } from './KeyboardShortcutsDialog'

describe('KeyboardShortcutsDialog', () => {
  beforeEach(() => {
    __resetPlatformCache()
    useUIStore.setState({ shortcutsOpen: false })
  })

  it('lists every group with keys for this platform', async () => {
    render(<KeyboardShortcutsDialog />)
    expect(screen.queryByTestId('shortcuts-dialog')).toBeNull()
    act(() => useUIStore.getState().setShortcutsOpen(true))
    expect(await screen.findByTestId('shortcuts-dialog')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Issue tabs' })).toBeVisible()
    expect(screen.getByTestId('shortcut-newIssue')).toHaveTextContent(
      /New issue(⌘N|Ctrl\+N)/
    )
    expect(await axeViolations(document.body)).toEqual([])
    act(() => useUIStore.getState().setShortcutsOpen(false))
    expect(screen.queryByTestId('shortcuts-dialog')).toBeNull()
  })
})
