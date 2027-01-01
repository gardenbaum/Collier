import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@/test/test-utils'
import userEvent from '@testing-library/user-event'
import { SettingsFileField } from './SettingsFileField'
import type { AppPreferences } from '@/lib/tauri-bindings'

const { cmd, dialog, mockToast, save, lang } = vi.hoisted(() => ({
  cmd: {
    exportPreferences: vi.fn(),
    importPreferences: vi.fn(),
    updateQuickPaneShortcut: vi.fn(),
  },
  dialog: { save: vi.fn(), open: vi.fn() },
  mockToast: { success: vi.fn(), error: vi.fn() },
  save: { mutateAsync: vi.fn(), isPending: false },
  lang: vi.fn(),
}))

const here: AppPreferences = {
  theme: 'system',
  quick_pane_shortcut: 'CommandOrControl+Shift+P',
  language: 'en',
  recent_repos: ['/here'],
}

vi.mock('@/lib/tauri-bindings', () => ({ commands: cmd }))
vi.mock('@tauri-apps/plugin-dialog', () => dialog)
vi.mock('sonner', () => ({ toast: mockToast }))
vi.mock('@/i18n/language-init', () => ({ initializeLanguage: lang }))
vi.mock('@/services/preferences', () => ({
  usePreferences: () => ({ data: here }),
  useSavePreferences: () => save,
}))

beforeEach(() => {
  vi.clearAllMocks()
  save.mutateAsync.mockResolvedValue(undefined)
  cmd.updateQuickPaneShortcut.mockResolvedValue({ status: 'ok', data: null })
})

describe('SettingsFileField', () => {
  it('exports to the chosen file', async () => {
    dialog.save.mockResolvedValue('/tmp/s.json')
    cmd.exportPreferences.mockResolvedValue({ status: 'ok', data: null })
    render(<SettingsFileField disabled={false} />)
    await userEvent.click(screen.getByTestId('settings-export'))
    await waitFor(() =>
      expect(cmd.exportPreferences).toHaveBeenCalledWith('/tmp/s.json')
    )
    expect(mockToast.success).toHaveBeenCalledWith('Settings exported')
  })

  it('does nothing when the save dialog is cancelled', async () => {
    dialog.save.mockResolvedValue(null)
    render(<SettingsFileField disabled={false} />)
    await userEvent.click(screen.getByTestId('settings-export'))
    await waitFor(() => expect(dialog.save).toHaveBeenCalled())
    expect(cmd.exportPreferences).not.toHaveBeenCalled()
  })

  it('reports a failed export', async () => {
    dialog.save.mockResolvedValue('/ro/s.json')
    cmd.exportPreferences.mockResolvedValue({
      status: 'error',
      error: { type: 'IoError', message: 'read-only' },
    })
    render(<SettingsFileField disabled={false} />)
    await userEvent.click(screen.getByTestId('settings-export'))
    await waitFor(() =>
      expect(mockToast.error).toHaveBeenCalledWith(
        'Could not export the settings',
        expect.anything()
      )
    )
  })

  it('imports, registers the new shortcut and applies the language', async () => {
    dialog.open.mockResolvedValue('/tmp/s.json')
    const imported = {
      ...here,
      theme: 'dark',
      language: 'fr',
      quick_pane_shortcut: 'CommandOrControl+Alt+K',
    }
    cmd.importPreferences.mockResolvedValue({ status: 'ok', data: imported })
    render(<SettingsFileField disabled={false} />)
    await userEvent.click(screen.getByTestId('settings-import'))
    await waitFor(() => expect(save.mutateAsync).toHaveBeenCalledWith(imported))
    expect(cmd.updateQuickPaneShortcut).toHaveBeenCalledWith(
      'CommandOrControl+Alt+K'
    )
    expect(lang).toHaveBeenCalledWith('fr')
    expect(mockToast.success).toHaveBeenCalledWith('Settings imported')
  })

  it('keeps the working shortcut when the OS refuses the imported one', async () => {
    dialog.open.mockResolvedValue('/tmp/s.json')
    cmd.importPreferences.mockResolvedValue({
      status: 'ok',
      data: { ...here, quick_pane_shortcut: 'Taken+Key', language: null },
    })
    cmd.updateQuickPaneShortcut.mockResolvedValue({
      status: 'error',
      error: 'taken',
    })
    render(<SettingsFileField disabled={false} />)
    await userEvent.click(screen.getByTestId('settings-import'))
    await waitFor(() =>
      expect(save.mutateAsync).toHaveBeenCalledWith({
        ...here,
        language: null,
        quick_pane_shortcut: 'CommandOrControl+Shift+P',
      })
    )
    expect(lang).toHaveBeenCalledWith(null)
  })

  it('reports a file that is not a settings file', async () => {
    dialog.open.mockResolvedValue('/tmp/x.json')
    cmd.importPreferences.mockResolvedValue({
      status: 'error',
      error: { type: 'ParseError', message: 'not a Collier settings file' },
    })
    render(<SettingsFileField disabled={false} />)
    await userEvent.click(screen.getByTestId('settings-import'))
    await waitFor(() =>
      expect(mockToast.error).toHaveBeenCalledWith(
        'Could not import the settings',
        expect.anything()
      )
    )
    expect(save.mutateAsync).not.toHaveBeenCalled()
  })

  it('does nothing when the open dialog is cancelled, and survives a failed save', async () => {
    dialog.open.mockResolvedValueOnce(null)
    render(<SettingsFileField disabled={false} />)
    await userEvent.click(screen.getByTestId('settings-import'))
    await waitFor(() => expect(dialog.open).toHaveBeenCalled())
    expect(cmd.importPreferences).not.toHaveBeenCalled()

    dialog.open.mockResolvedValueOnce('/tmp/s.json')
    cmd.importPreferences.mockResolvedValue({ status: 'ok', data: here })
    save.mutateAsync.mockRejectedValueOnce(new Error('disk full'))
    await userEvent.click(screen.getByTestId('settings-import'))
    await waitFor(() => expect(save.mutateAsync).toHaveBeenCalled())
    expect(mockToast.success).not.toHaveBeenCalled()
    expect(cmd.updateQuickPaneShortcut).not.toHaveBeenCalled()
  })

  it('registers the old shortcut again when the import cannot be saved', async () => {
    dialog.open.mockResolvedValue('/tmp/s.json')
    cmd.importPreferences.mockResolvedValue({
      status: 'ok',
      data: { ...here, quick_pane_shortcut: 'CommandOrControl+Alt+K' },
    })
    save.mutateAsync.mockRejectedValueOnce(new Error('disk full'))
    render(<SettingsFileField disabled={false} />)
    await userEvent.click(screen.getByTestId('settings-import'))
    await waitFor(() =>
      expect(cmd.updateQuickPaneShortcut).toHaveBeenLastCalledWith(
        'CommandOrControl+Shift+P'
      )
    )
    expect(cmd.updateQuickPaneShortcut).toHaveBeenCalledTimes(2)
  })
})
