import { describe, it, expect, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@/test/test-utils'
import { PreferencesDialog } from './PreferencesDialog'
import { useUIStore } from '@/store/ui-store'
import { axeViolations } from '@/test/axe'

describe('PreferencesDialog', () => {
  beforeEach(() => {
    useUIStore.setState({
      sidebarVisible: true,
      commandPaletteOpen: false,
      preferencesOpen: true,
      lastQuickPaneEntry: null,
    })
  })

  it('renders nothing in the open state area when preferencesOpen is false (dialog handles its own rendering)', () => {
    useUIStore.setState({ preferencesOpen: false })
    render(<PreferencesDialog />)
    // The dialog mounts but Radix hides content via portal; the nav buttons
    // should not be reachable from outside the portal.
    expect(screen.queryByTestId('prefs-nav-general')).toBeNull()
  })

  it('shows the General pane by default when the dialog opens', async () => {
    render(<PreferencesDialog />)
    // The header text comes from the i18n key preferences.general
    expect(screen.getByTestId('prefs-nav-general')).toHaveAttribute(
      'aria-current',
      'page'
    )
    expect(screen.getByTestId('prefs-nav-appearance')).not.toHaveAttribute(
      'aria-current',
      'page'
    )
    expect(screen.getByTestId('prefs-nav-advanced')).not.toHaveAttribute(
      'aria-current',
      'page'
    )
    // Tempo-02 package 5: no axe violations in this state.
    expect(await axeViolations(document.body)).toEqual([])
  })

  it('switches to the Appearance pane when its nav button is clicked', () => {
    render(<PreferencesDialog />)
    fireEvent.click(screen.getByTestId('prefs-nav-appearance'))
    expect(screen.getByTestId('prefs-nav-appearance')).toHaveAttribute(
      'aria-current',
      'page'
    )
    expect(screen.getByTestId('prefs-nav-general')).not.toHaveAttribute(
      'aria-current',
      'page'
    )
  })

  it('switches to the Advanced pane when its nav button is clicked', () => {
    render(<PreferencesDialog />)
    fireEvent.click(screen.getByTestId('prefs-nav-advanced'))
    expect(screen.getByTestId('prefs-nav-advanced')).toHaveAttribute(
      'aria-current',
      'page'
    )
    expect(screen.getByTestId('prefs-nav-general')).not.toHaveAttribute(
      'aria-current',
      'page'
    )
  })

  it('offers the Agents and Keyboard pages (wave 2027 B7)', () => {
    render(<PreferencesDialog />)
    fireEvent.click(screen.getByTestId('prefs-nav-agents'))
    expect(screen.getByTestId('prefs-nav-agents')).toHaveAttribute(
      'aria-current',
      'page'
    )
    expect(screen.getByTestId('agent-notifications')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('prefs-nav-keyboard'))
    expect(screen.getByTestId('prefs-show-shortcuts')).toBeInTheDocument()
  })

  it('switches back to General after cycling through Appearance and Advanced', () => {
    render(<PreferencesDialog />)
    fireEvent.click(screen.getByTestId('prefs-nav-appearance'))
    fireEvent.click(screen.getByTestId('prefs-nav-advanced'))
    fireEvent.click(screen.getByTestId('prefs-nav-general'))
    expect(screen.getByTestId('prefs-nav-general')).toHaveAttribute(
      'aria-current',
      'page'
    )
  })

  it('names each pane in the navigation with visible text', () => {
    render(<PreferencesDialog />)
    for (const id of ['general', 'appearance', 'advanced']) {
      const button = screen.getByTestId(`prefs-nav-${id}`)
      expect(button).not.toHaveAttribute('aria-label')
      expect(button.textContent?.trim()).not.toBe('')
    }
  })
})
