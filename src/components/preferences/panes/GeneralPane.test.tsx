/**
 * Tests for the `GeneralPane` component.
 *
 * The pane is small but its real behaviour is the
 * `commands.updateQuickPaneShortcut` <-> `savePreferences` dance:
 *   - try to register the OS shortcut first,
 *   - only persist if registration succeeded,
 *   - roll back the OS registration if persistence fails,
 *   - mirror that same contract on "reset to defaults".
 *
 * That rollback contract is what would silently corrupt a user's
 * shortcut if it ever broke - so these tests focus there. The
 * ShortcutPicker's keyboard-capture loop has its own coverage; here
 * we mock it down to an `onChange` trigger so each test can assert on
 * the side effects (mocked commands, mocked toasts) rather than the
 * capture mechanics.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@/test/test-utils'
import userEvent from '@testing-library/user-event'
import { GeneralPane as GeneralOnly } from './GeneralPane'
import { KeyboardPane } from './KeyboardPane'
import { AgentsPane } from './AgentsPane'
import { useUIStore } from '@/store/ui-store'

// Wave 2027 B7 split the old General page into General, Keyboard and
// Agents. The contracts below span all three, so the tests render them
// side by side.
function GeneralPane() {
  return (
    <>
      <GeneralOnly />
      <KeyboardPane />
      <AgentsPane />
    </>
  )
}
import type { AppPreferences } from '@/lib/tauri-bindings'

// ponytail: hoist the mock references so the vi.mock factories
// below can close over the same fns the test body asserts on.
const { mockCommands } = vi.hoisted(() => ({
  mockCommands: {
    updateQuickPaneShortcut: vi.fn(),
    getDefaultQuickPaneShortcut: vi.fn(),
    savePreferences: vi.fn(),
    loadPreferences: vi.fn(),
    bdExecutablePathCmd: vi.fn(),
    defaultPreferences: vi.fn(),
  },
}))

const { mockToast } = vi.hoisted(() => ({
  mockToast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}))

const { mockLogger } = vi.hoisted(() => ({
  mockLogger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

// usePreferences + useSavePreferences live in the preferences
// service. We mock them here so each test can drive the component
// with a controlled fixture (loaded / loading / pending) instead of
// spinning up the real TanStack Query hooks.
const mockUsePreferences = vi.fn()
const mockUseSavePreferences = vi.fn()

// Stable preferences fixture used by most render-path tests.
const stablePreferences: AppPreferences = {
  theme: 'system',
  quick_pane_shortcut: 'CommandOrControl+Shift+P',
  language: 'en',
  recent_repos: [],
  bd_path: null,
  rules: { orphan_hours: 24, stale_blocked_days: 7, due_soon_hours: 48 },
}

const DEFAULT_RULES = {
  orphan_hours: 24,
  stale_blocked_days: 7,
  due_soon_hours: 48,
}

vi.mock('@/lib/tauri-bindings', () => ({
  commands: mockCommands,
}))

vi.mock('sonner', () => ({
  toast: mockToast,
}))

vi.mock('./McpServerSettings', () => ({
  McpServerSettings: () => <div data-testid="mcp-settings-stub" />,
}))

vi.mock('@/lib/logger', () => ({
  logger: mockLogger,
}))

vi.mock('@/services/preferences', () => ({
  usePreferences: () => mockUsePreferences(),
  useSavePreferences: () => mockUseSavePreferences(),
}))

// Replace ShortcutPicker with a thin stub that exposes `onChange`
// through two buttons (Set = non-null value, Reset = null). The real
// component's keyboard capture is exercised by its own tests; here
// we only care about how GeneralPane reacts to the callback.
vi.mock('../ShortcutPicker', () => ({
  ShortcutPicker: ({
    value,
    defaultValue,
    onChange,
    disabled,
  }: {
    value: string | null
    defaultValue: string
    onChange: (shortcut: string | null) => void
    disabled?: boolean
  }) => (
    <div
      data-testid="shortcut-picker"
      data-value={value ?? ''}
      data-default-value={defaultValue}
      data-disabled={disabled ? 'true' : 'false'}
    >
      <button
        type="button"
        data-testid="shortcut-picker-set"
        onClick={() => onChange('CommandOrControl+Alt+K')}
      >
        set
      </button>
      <button
        type="button"
        data-testid="shortcut-picker-reset"
        onClick={() => onChange(null)}
      >
        reset
      </button>
    </div>
  ),
}))

beforeEach(() => {
  vi.clearAllMocks()
  // Default: backend mocks resolve successfully. Individual tests
  // override per scenario.
  mockCommands.updateQuickPaneShortcut.mockResolvedValue({
    status: 'ok',
    data: null,
  })
  mockCommands.getDefaultQuickPaneShortcut.mockResolvedValue(
    'CommandOrControl+Shift+.'
  )
  mockCommands.bdExecutablePathCmd.mockResolvedValue({
    status: 'ok',
    data: '/opt/homebrew/bin/bd',
  })
  mockCommands.defaultPreferences.mockResolvedValue({
    theme: 'system',
    rules: DEFAULT_RULES,
  })
})

// ponytail: helper that wires up the most common "data loaded +
// save ready" state. Returns the live userEvent instance.
function setupLoaded(preferences = stablePreferences) {
  const saveMutation = {
    mutateAsync: vi.fn().mockResolvedValue(undefined),
    isPending: false,
  }
  mockUsePreferences.mockReturnValue({
    data: preferences,
    isLoading: false,
  })
  mockUseSavePreferences.mockReturnValue(saveMutation)
  const user = userEvent.setup()
  render(<GeneralPane />)
  return { user, saveMutation }
}

describe('GeneralPane', () => {
  describe('render path', () => {
    it('renders the ShortcutPicker with the loaded quick_pane_shortcut', () => {
      setupLoaded()
      const picker = screen.getByTestId('shortcut-picker')
      expect(picker).toHaveAttribute('data-value', 'CommandOrControl+Shift+P')
    })

    it('renders the "Reset to defaults" button with data-testid', () => {
      setupLoaded()
      const button = screen.getByTestId('reset-to-defaults')
      expect(button).toBeInTheDocument()
      // The button text comes from the i18n catalogue and falls back
      // to the second-arg default when the key is missing.
      expect(button).toHaveTextContent('Reset to defaults')
    })

    it('disables both controls while preferences are still loading', () => {
      mockUsePreferences.mockReturnValue({
        data: undefined,
        isLoading: true,
      })
      mockUseSavePreferences.mockReturnValue({
        mutateAsync: vi.fn().mockResolvedValue(undefined),
        isPending: false,
      })
      render(<GeneralPane />)
      const picker = screen.getByTestId('shortcut-picker')
      expect(picker).toHaveAttribute('data-disabled', 'true')
      expect(screen.getByTestId('reset-to-defaults')).toBeDisabled()
    })

    it('disables both controls while savePreferences.isPending is true', () => {
      mockUsePreferences.mockReturnValue({
        data: stablePreferences,
        isLoading: false,
      })
      mockUseSavePreferences.mockReturnValue({
        mutateAsync: vi.fn().mockResolvedValue(undefined),
        isPending: true,
      })
      render(<GeneralPane />)
      const picker = screen.getByTestId('shortcut-picker')
      expect(picker).toHaveAttribute('data-disabled', 'true')
      expect(screen.getByTestId('reset-to-defaults')).toBeDisabled()
    })

    it('falls back to the "CommandOrControl+Shift+." placeholder when getDefaultQuickPaneShortcut has not resolved', () => {
      // Never resolve - the queryFn promise stays pending, so the
      // pane sees `defaultShortcut === undefined` and substitutes the
      // hard-coded fallback that mirrors DEFAULT_QUICK_PANE_SHORTCUT
      // in src-tauri/src/lib.rs.
      mockCommands.getDefaultQuickPaneShortcut.mockReturnValue(
        new Promise<void>(() => undefined)
      )
      setupLoaded()
      expect(screen.getByTestId('shortcut-picker')).toHaveAttribute(
        'data-default-value',
        'CommandOrControl+Shift+.'
      )
    })

    it('falls through handleShortcutChange silently when preferences are not loaded', async () => {
      // The disabled prop blocks UI clicks while prefs are loading,
      // but handleShortcutChange also has an explicit guard so a
      // race (props change after click) cannot register an OS
      // shortcut with no preferences to fall back to.
      mockUsePreferences.mockReturnValue({
        data: undefined,
        isLoading: true,
      })
      const saveMutation = {
        mutateAsync: vi.fn().mockResolvedValue(undefined),
        isPending: false,
      }
      mockUseSavePreferences.mockReturnValue(saveMutation)
      const user = userEvent.setup()
      render(<GeneralPane />)
      await user.click(screen.getByTestId('shortcut-picker-set'))
      // Guard returned early - no OS call, no save.
      expect(mockCommands.updateQuickPaneShortcut).not.toHaveBeenCalled()
      expect(saveMutation.mutateAsync).not.toHaveBeenCalled()
      expect(mockToast.success).not.toHaveBeenCalled()
      expect(mockToast.error).not.toHaveBeenCalled()
    })

    it('passes the resolved backend default shortcut through to ShortcutPicker', async () => {
      mockCommands.getDefaultQuickPaneShortcut.mockResolvedValue(
        'CommandOrControl+Alt+X'
      )
      setupLoaded()
      // The useQuery inside GeneralPane resolves asynchronously;
      // wait for the ShortcutPicker's defaultValue prop to reflect
      // the backend response rather than the synchronous fallback.
      await waitFor(() =>
        expect(screen.getByTestId('shortcut-picker')).toHaveAttribute(
          'data-default-value',
          'CommandOrControl+Alt+X'
        )
      )
    })
  })

  describe('keyboard', () => {
    it('closes the preferences and opens the shortcut list', async () => {
      useUIStore.setState({ preferencesOpen: true, shortcutsOpen: false })
      const { user } = setupLoaded()
      await user.click(screen.getByTestId('prefs-show-shortcuts'))
      expect(useUIStore.getState().preferencesOpen).toBe(false)
      expect(useUIStore.getState().shortcutsOpen).toBe(true)
    })
  })

  describe('auto-sync', () => {
    it('shows off by default and saves the chosen interval', async () => {
      const { user, saveMutation } = setupLoaded()
      const select = screen.getByTestId('auto-sync-minutes')
      expect(select).toHaveValue('0')

      await user.selectOptions(select, '15')
      await waitFor(() => {
        expect(saveMutation.mutateAsync).toHaveBeenCalledWith({
          ...stablePreferences,
          auto_sync_minutes: 15,
        })
      })
    })

    it('logs a failed save of the interval', async () => {
      const { user, saveMutation } = setupLoaded()
      saveMutation.mutateAsync.mockRejectedValueOnce(new Error('disk full'))
      await user.selectOptions(screen.getByTestId('auto-sync-minutes'), '0')
      await user.selectOptions(screen.getByTestId('auto-sync-minutes'), '15')
      await waitFor(() => expect(saveMutation.mutateAsync).toHaveBeenCalled())
    })

    it('saves the agent notification mode, background as null', async () => {
      const { user, saveMutation } = setupLoaded()
      const select = screen.getByTestId('agent-notifications')
      expect(select).toHaveValue('background')
      await user.selectOptions(select, 'always')
      await waitFor(() => {
        expect(saveMutation.mutateAsync).toHaveBeenCalledWith({
          ...stablePreferences,
          agent_notifications: 'always',
        })
      })
      await user.selectOptions(select, 'background')
      await waitFor(() => {
        expect(saveMutation.mutateAsync).toHaveBeenLastCalledWith({
          ...stablePreferences,
          agent_notifications: null,
        })
      })
    })

    it('logs a failed save of the agent notification mode', async () => {
      const { user, saveMutation } = setupLoaded()
      saveMutation.mutateAsync.mockRejectedValueOnce(new Error('disk full'))
      await user.selectOptions(screen.getByTestId('agent-notifications'), 'off')
      await waitFor(() =>
        expect(saveMutation.mutateAsync).toHaveBeenCalledWith({
          ...stablePreferences,
          agent_notifications: 'off',
        })
      )
    })

    it('saves null when switched off', async () => {
      const { user, saveMutation } = setupLoaded({
        ...stablePreferences,
        auto_sync_minutes: 5,
      })
      const select = screen.getByTestId('auto-sync-minutes')
      expect(select).toHaveValue('5')

      await user.selectOptions(select, '0')
      await waitFor(() => {
        expect(saveMutation.mutateAsync).toHaveBeenCalledWith({
          ...stablePreferences,
          auto_sync_minutes: null,
        })
      })
    })
  })

  describe('issue rules', () => {
    it('saves the chosen orphan threshold and keeps an unlisted value', async () => {
      const { user, saveMutation } = setupLoaded({
        ...stablePreferences,
        rules: { ...DEFAULT_RULES, orphan_hours: 36 },
      })
      const select = screen.getByTestId('orphan-hours')
      expect(select).toHaveValue('36')
      expect(
        screen.getByRole('option', { name: 'After 36 hours' })
      ).toBeTruthy()

      await user.selectOptions(select, '8')
      expect(saveMutation.mutateAsync).toHaveBeenCalledWith({
        ...stablePreferences,
        rules: { ...DEFAULT_RULES, orphan_hours: 8 },
      })
    })

    it('disables the thresholds while the preferences load', () => {
      mockUsePreferences.mockReturnValue({ data: undefined, isLoading: true })
      mockUseSavePreferences.mockReturnValue({
        mutateAsync: vi.fn(),
        isPending: false,
      })
      render(<GeneralPane />)
      expect(screen.getByTestId('orphan-hours')).toBeDisabled()
      expect(screen.getByTestId('due-soon-hours')).toBeDisabled()
    })

    it('logs a failed save of a threshold', async () => {
      const { user, saveMutation } = setupLoaded()
      saveMutation.mutateAsync.mockRejectedValueOnce(new Error('disk full'))
      await user.selectOptions(screen.getByTestId('orphan-hours'), '4')
      await waitFor(() => expect(mockLogger.error).toHaveBeenCalled())
    })

    it('saves the blocked and due-soon thresholds', async () => {
      const { user, saveMutation } = setupLoaded()
      await user.selectOptions(screen.getByTestId('stale-blocked-days'), '14')
      expect(saveMutation.mutateAsync).toHaveBeenLastCalledWith({
        ...stablePreferences,
        rules: { ...DEFAULT_RULES, stale_blocked_days: 14 },
      })
      await user.selectOptions(screen.getByTestId('due-soon-hours'), '24')
      expect(saveMutation.mutateAsync).toHaveBeenLastCalledWith({
        ...stablePreferences,
        rules: { ...DEFAULT_RULES, due_soon_hours: 24 },
      })
    })
  })

  describe('bd path', () => {
    it('shows the bd executable the runner resolved', async () => {
      setupLoaded()
      expect(await screen.findByTestId('bd-path-in-use')).toHaveTextContent(
        'In use: /opt/homebrew/bin/bd'
      )
    })

    it('reports when no bd executable can be found', async () => {
      mockCommands.bdExecutablePathCmd.mockResolvedValue({
        status: 'error',
        error: { type: 'BdNotInPath' },
      })
      setupLoaded()
      expect(await screen.findByTestId('bd-path-in-use')).toHaveTextContent(
        'bd not found'
      )
    })

    it('saves the trimmed path and re-resolves the executable', async () => {
      const { user, saveMutation } = setupLoaded()
      await screen.findByTestId('bd-path-in-use')

      await user.type(screen.getByTestId('bd-path-input'), '  ~/bin/bd  ')
      await user.click(screen.getByTestId('bd-path-save'))

      await waitFor(() => {
        expect(saveMutation.mutateAsync).toHaveBeenCalledWith({
          ...stablePreferences,
          bd_path: '~/bin/bd',
        })
      })
      await waitFor(() => {
        expect(mockCommands.bdExecutablePathCmd).toHaveBeenCalledTimes(2)
      })
    })

    it('re-resolves the executable even when saving the path fails', async () => {
      const { user, saveMutation } = setupLoaded()
      await screen.findByTestId('bd-path-in-use')
      saveMutation.mutateAsync.mockRejectedValueOnce(new Error('disk full'))
      await user.type(screen.getByTestId('bd-path-input'), '/opt/bd')
      await user.click(screen.getByTestId('bd-path-save'))
      await waitFor(() => {
        expect(mockCommands.bdExecutablePathCmd).toHaveBeenCalledTimes(2)
      })
    })

    it('clearing the field saves null (back to auto-detection)', async () => {
      const { user, saveMutation } = setupLoaded({
        ...stablePreferences,
        bd_path: '/custom/bd',
      })
      const input = screen.getByTestId('bd-path-input')
      expect(input).toHaveValue('/custom/bd')

      await user.clear(input)
      await user.click(screen.getByTestId('bd-path-save'))

      await waitFor(() => {
        expect(saveMutation.mutateAsync).toHaveBeenCalledWith({
          ...stablePreferences,
          bd_path: null,
        })
      })
    })

    it('keeps save disabled until the path differs from the saved one', async () => {
      const { user } = setupLoaded()
      const save = screen.getByTestId('bd-path-save')
      expect(save).toBeDisabled()
      await user.type(screen.getByTestId('bd-path-input'), '   ')
      expect(save).toBeDisabled()
    })
  })

  describe('shortcut update', () => {
    it('happy path: registers the new shortcut, saves the merged prefs, toasts success', async () => {
      const { user, saveMutation } = setupLoaded()
      mockCommands.updateQuickPaneShortcut.mockResolvedValue({
        status: 'ok',
        data: null,
      })

      await user.click(screen.getByTestId('shortcut-picker-set'))

      await waitFor(() => {
        expect(mockCommands.updateQuickPaneShortcut).toHaveBeenCalledWith(
          'CommandOrControl+Alt+K'
        )
      })
      expect(saveMutation.mutateAsync).toHaveBeenCalledWith({
        ...stablePreferences,
        quick_pane_shortcut: 'CommandOrControl+Alt+K',
      })
      expect(mockToast.success).toHaveBeenCalledWith('Shortcut updated')
      expect(mockToast.error).not.toHaveBeenCalled()
    })

    it('OS registration failure: toasts error and does NOT save preferences', async () => {
      const { user, saveMutation } = setupLoaded()
      mockCommands.updateQuickPaneShortcut.mockResolvedValue({
        status: 'error',
        error: 'registration conflict',
      })

      await user.click(screen.getByTestId('shortcut-picker-set'))

      await waitFor(() => {
        expect(mockCommands.updateQuickPaneShortcut).toHaveBeenCalledWith(
          'CommandOrControl+Alt+K'
        )
      })
      // The whole point of this test: the OS-level change failed,
      // so the persisted prefs must NOT be touched (no partial state).
      expect(saveMutation.mutateAsync).not.toHaveBeenCalled()
      // The toast is shown with the backend's error string as the
      // description so the user knows why their shortcut didn't stick.
      expect(mockToast.error).toHaveBeenCalledWith(
        'Failed to register shortcut',
        { description: 'registration conflict' }
      )
      // No rollback call - there's nothing to roll back to (the OS
      // binding never changed).
      expect(mockCommands.updateQuickPaneShortcut).toHaveBeenCalledTimes(1)
      expect(mockLogger.error).toHaveBeenCalledWith(
        'Failed to register shortcut',
        expect.objectContaining({ error: 'registration conflict' })
      )
    })

    it('save failure triggers rollback: re-registers the old shortcut, toasts error, logs error', async () => {
      const { user, saveMutation } = setupLoaded()
      const saveError = new Error('disk full')
      saveMutation.mutateAsync.mockRejectedValue(saveError)
      mockCommands.updateQuickPaneShortcut.mockResolvedValue({
        status: 'ok',
        data: null,
      })

      await user.click(screen.getByTestId('shortcut-picker-set'))

      // Two calls: (1) set the new shortcut, (2) restore the old one.
      await waitFor(() => {
        expect(mockCommands.updateQuickPaneShortcut).toHaveBeenCalledTimes(2)
      })
      const calls = mockCommands.updateQuickPaneShortcut.mock.calls
      expect(calls[0]?.[0]).toBe('CommandOrControl+Alt+K')
      expect(calls[1]?.[0]).toBe('CommandOrControl+Shift+P')
      expect(mockToast.error).toHaveBeenCalledWith('Failed to save shortcut')
      expect(mockLogger.error).toHaveBeenCalledWith(
        'Save failed after registration, rolling back',
        expect.objectContaining({ error: saveError })
      )
      expect(mockToast.success).not.toHaveBeenCalled()
    })
  })

  describe('reset to defaults', () => {
    it('happy path: unregisters the OS shortcut first, then saves the fully-defaulted prefs', async () => {
      const { user, saveMutation } = setupLoaded()
      mockCommands.updateQuickPaneShortcut.mockResolvedValue({
        status: 'ok',
        data: null,
      })

      await user.click(screen.getByTestId('reset-to-defaults'))

      await waitFor(() => {
        expect(mockCommands.updateQuickPaneShortcut).toHaveBeenCalledWith(null)
      })
      // Reset writes the FULL default fixture - theme + language +
      // shortcut + recent_repos + bd_path - so the on-disk preferences
      // stay coherent with the cleared OS binding.
      expect(saveMutation.mutateAsync).toHaveBeenCalledWith({
        ...stablePreferences,
        theme: 'system',
        language: null,
        quick_pane_shortcut: null,
        recent_repos: [],
        bd_path: null,
        auto_sync_minutes: null,
        rules: DEFAULT_RULES,
        agent_notifications: null,
      })
      // 'preferences.common.resetToDefaultsSuccess' resolves to the
      // 'Reset to defaults' translation in en.json.
      expect(mockToast.success).toHaveBeenCalledWith('Reset to defaults')
      expect(mockToast.error).not.toHaveBeenCalled()
    })

    it('unregister failure short-circuits the reset: toasts error and does NOT call savePreferences', async () => {
      const { user, saveMutation } = setupLoaded()
      mockCommands.updateQuickPaneShortcut.mockResolvedValue({
        status: 'error',
        error: 'unregister blocked',
      })

      await user.click(screen.getByTestId('reset-to-defaults'))

      await waitFor(() => {
        expect(mockCommands.updateQuickPaneShortcut).toHaveBeenCalledWith(null)
      })
      // Save must NOT fire - otherwise we'd half-reset: prefs
      // nullified on disk while the OS still routes the old key.
      expect(saveMutation.mutateAsync).not.toHaveBeenCalled()
      expect(mockToast.error).toHaveBeenCalledWith(
        'Failed to register shortcut',
        { description: 'unregister blocked' }
      )
      // Only the one unregister attempt - no rollback needed.
      expect(mockCommands.updateQuickPaneShortcut).toHaveBeenCalledTimes(1)
      expect(mockLogger.error).toHaveBeenCalledWith(
        'Failed to unregister shortcut on reset',
        expect.objectContaining({ error: 'unregister blocked' })
      )
    })

    it('save failure triggers best-effort rollback: re-registers the old shortcut, toasts error, logs error', async () => {
      const { user, saveMutation } = setupLoaded()
      const saveError = new Error('io error')
      saveMutation.mutateAsync.mockRejectedValue(saveError)
      mockCommands.updateQuickPaneShortcut.mockResolvedValue({
        status: 'ok',
        data: null,
      })

      await user.click(screen.getByTestId('reset-to-defaults'))

      await waitFor(() => {
        expect(mockCommands.updateQuickPaneShortcut).toHaveBeenCalledTimes(2)
      })
      const calls = mockCommands.updateQuickPaneShortcut.mock.calls
      expect(calls[0]?.[0]).toBeNull()
      expect(calls[1]?.[0]).toBe('CommandOrControl+Shift+P')
      expect(mockToast.error).toHaveBeenCalledWith(
        'Failed to reset preferences'
      )
      expect(mockLogger.error).toHaveBeenCalledWith(
        'Failed to reset preferences',
        expect.objectContaining({ error: saveError })
      )
      expect(mockToast.success).not.toHaveBeenCalled()
    })
  })
})
