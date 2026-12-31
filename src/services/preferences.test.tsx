import { describe, it, expect, beforeEach, vi } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type React from 'react'

const { mockCommands } = vi.hoisted(() => ({
  mockCommands: {
    loadPreferences: vi.fn(),
    savePreferences: vi.fn(),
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

vi.mock('@/lib/tauri-bindings', () => ({
  commands: mockCommands,
}))

vi.mock('sonner', () => ({
  toast: mockToast,
}))

vi.mock('@/lib/logger', () => ({
  logger: mockLogger,
}))

const { listeners } = vi.hoisted(() => ({
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
}))

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(
    (name: string, handler: (event: { payload: unknown }) => void) => {
      listeners.set(name, handler)
      return Promise.resolve(() => listeners.delete(name))
    }
  ),
}))

import {
  installPreferencesSync,
  migrateLegacyAgentPrefs,
  usePreferences,
  useRules,
  useSavePreferences,
  preferencesQueryKeys,
} from './preferences'

function createWrapper({ queryRetry = 0 }: { queryRetry?: number } = {}) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: queryRetry, retryDelay: 0 },
      mutations: { retry: false },
    },
  })
  const Wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
  Wrapper.displayName = 'QueryWrapper'
  return Wrapper
}

describe('preferencesQueryKeys', () => {
  it('exposes a stable root key', () => {
    expect(preferencesQueryKeys.all).toEqual(['preferences'])
  })

  it('returns a fresh array per call but with the same contents', () => {
    const a = preferencesQueryKeys.preferences()
    const b = preferencesQueryKeys.preferences()
    expect(a).toEqual(b)
    expect(a).not.toBe(b) // fresh array, not a shared reference
  })
})

describe('usePreferences', () => {
  beforeEach(() => {
    mockCommands.loadPreferences.mockReset()
    mockToast.error.mockReset()
    mockLogger.debug.mockReset()
    mockLogger.info.mockReset()
    mockLogger.error.mockReset()
  })

  it('returns the loaded preferences on success', async () => {
    const prefs = {
      theme: 'dark',
      quick_pane_shortcut: 'Cmd+K',
      language: 'en',
    }
    mockCommands.loadPreferences.mockResolvedValue({
      status: 'ok',
      data: prefs,
    })
    const { result } = renderHook(() => usePreferences(), {
      wrapper: createWrapper(),
    })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(result.current.data).toEqual(prefs)
  })

  it('does not fabricate defaults when the backend cannot read the file', async () => {
    // The backend returns defaults itself for a missing file, so an
    // error means an unreadable/corrupt preferences.json. Callers save
    // `{ ...preferences, x }`; fabricated defaults would wipe
    // recent_repos and bd_path on the next save.
    mockCommands.loadPreferences.mockResolvedValue({
      status: 'error',
      error: { type: 'IoError', message: 'Failed to parse preferences' },
    })
    const { result } = renderHook(() => usePreferences(), {
      // App-wide retries must not apply: a parse error is deterministic.
      wrapper: createWrapper({ queryRetry: 3 }),
    })
    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(result.current.data).toBeUndefined()
    expect(mockCommands.loadPreferences).toHaveBeenCalledTimes(1)
    expect(mockToast.error).toHaveBeenCalledTimes(1)
    expect(mockToast.error).toHaveBeenCalledWith(
      'Failed to load preferences',
      expect.objectContaining({ description: 'Failed to parse preferences' })
    )
    expect(mockLogger.error).toHaveBeenCalledWith(
      'Failed to load preferences',
      expect.objectContaining({ error: expect.anything() })
    )
  })
})

describe('useSavePreferences', () => {
  beforeEach(() => {
    mockCommands.savePreferences.mockReset()
    mockToast.success.mockReset()
    mockToast.error.mockReset()
    mockLogger.debug.mockReset()
    mockLogger.info.mockReset()
    mockLogger.error.mockReset()
  })

  it('forwards the preferences to the backend and toasts success', async () => {
    mockCommands.savePreferences.mockResolvedValue({
      status: 'ok',
      data: null,
    })
    const wrapper = createWrapper()
    const { result } = renderHook(
      () => ({
        save: useSavePreferences(),
      }),
      { wrapper }
    )
    const newPrefs = {
      theme: 'light',
      quick_pane_shortcut: null,
      language: 'fr',
    }
    await act(async () => {
      await result.current.save.mutateAsync(newPrefs)
    })
    expect(mockCommands.savePreferences).toHaveBeenCalledWith(newPrefs)
    expect(mockToast.success).toHaveBeenCalledWith('Preferences saved')
  })

  it('toasts an error and throws when the backend returns an error with a message field', async () => {
    mockCommands.savePreferences.mockResolvedValue({
      status: 'error',
      error: { type: 'IoError', message: 'permission denied' },
    })
    const { result } = renderHook(() => useSavePreferences(), {
      wrapper: createWrapper(),
    })
    const prefs = {
      theme: 'dark',
      quick_pane_shortcut: null,
      language: 'en',
    }
    await act(async () => {
      await expect(result.current.mutateAsync(prefs)).rejects.toThrow(
        'permission denied'
      )
    })
    expect(mockToast.error).toHaveBeenCalledWith(
      'Failed to save preferences',
      expect.objectContaining({ description: 'permission denied' })
    )
  })

  it('describes message-less errors with the translated variant sentence', async () => {
    mockCommands.savePreferences.mockResolvedValue({
      status: 'error',
      error: { type: 'NotFound', id: 'whatever' },
    })
    const { result } = renderHook(() => useSavePreferences(), {
      wrapper: createWrapper(),
    })
    const prefs = {
      theme: 'dark',
      quick_pane_shortcut: null,
      language: 'en',
    }
    await act(async () => {
      await expect(result.current.mutateAsync(prefs)).rejects.toThrow()
    })
    expect(mockToast.error).toHaveBeenCalledWith(
      'Failed to save preferences',
      expect.objectContaining({ description: 'Not found: whatever' })
    )
  })
})

const RULES = { orphan_hours: 24, stale_blocked_days: 7, due_soon_hours: 48 }

describe('rule thresholds (Tempo-01 package 5)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
  })

  it('useRules gives all three thresholds once the preferences load', async () => {
    mockCommands.loadPreferences.mockResolvedValue({
      status: 'ok',
      data: { theme: 'system', rules: RULES },
    })
    const { result } = renderHook(() => useRules(), {
      wrapper: createWrapper(),
    })
    expect(result.current).toBeUndefined()
    await waitFor(() => expect(result.current).toEqual(RULES))
  })

  it('useRules stays undefined while a threshold is missing', async () => {
    mockCommands.loadPreferences.mockResolvedValue({
      status: 'ok',
      data: { theme: 'system', rules: { orphan_hours: 8 } },
    })
    const { result } = renderHook(
      () => ({ rules: useRules(), prefs: usePreferences() }),
      { wrapper: createWrapper() }
    )
    await waitFor(() => expect(result.current.prefs.isSuccess).toBe(true))
    expect(result.current.rules).toBeUndefined()
  })

  it('a save in any window updates the copy here', async () => {
    const client = new QueryClient()
    const unlisten = await installPreferencesSync(client)
    const saved = { theme: 'dark', rules: { ...RULES, orphan_hours: 4 } }
    listeners.get('preferences-changed')?.({ payload: saved })
    expect(client.getQueryData(preferencesQueryKeys.preferences())).toEqual(
      saved
    )
    unlisten()
    expect(listeners.has('preferences-changed')).toBe(false)
  })

  it('moves an old orphan threshold into the preferences once', async () => {
    localStorage.setItem(
      'collier-agent-prefs',
      JSON.stringify({ state: { orphanHours: 72 }, version: 1 })
    )
    const prefs = { theme: 'system', rules: RULES }
    mockCommands.loadPreferences.mockResolvedValue({
      status: 'ok',
      data: prefs,
    })
    mockCommands.savePreferences.mockResolvedValue({ status: 'ok', data: null })
    await migrateLegacyAgentPrefs()
    expect(mockCommands.savePreferences).toHaveBeenCalledWith({
      ...prefs,
      rules: { ...RULES, orphan_hours: 72 },
    })
    expect(localStorage.getItem('collier-agent-prefs')).toBeNull()
  })

  it('drops an old entry that matches without saving', async () => {
    localStorage.setItem(
      'collier-agent-prefs',
      JSON.stringify({ state: { orphanHours: 24 } })
    )
    mockCommands.loadPreferences.mockResolvedValue({
      status: 'ok',
      data: { theme: 'system', rules: RULES },
    })
    await migrateLegacyAgentPrefs()
    expect(mockCommands.savePreferences).not.toHaveBeenCalled()
    expect(localStorage.getItem('collier-agent-prefs')).toBeNull()
  })

  it('keeps the old entry when the preferences cannot be read or saved', async () => {
    localStorage.setItem(
      'collier-agent-prefs',
      JSON.stringify({ state: { orphanHours: 8 } })
    )
    mockCommands.loadPreferences.mockResolvedValue({
      status: 'error',
      error: { type: 'IoError', message: 'x' },
    })
    await migrateLegacyAgentPrefs()
    expect(localStorage.getItem('collier-agent-prefs')).not.toBeNull()

    mockCommands.loadPreferences.mockResolvedValue({
      status: 'ok',
      data: { theme: 'system', rules: RULES },
    })
    mockCommands.savePreferences.mockResolvedValue({
      status: 'error',
      error: { type: 'IoError', message: 'x' },
    })
    await migrateLegacyAgentPrefs()
    expect(localStorage.getItem('collier-agent-prefs')).not.toBeNull()

    localStorage.setItem('collier-agent-prefs', '{broken')
    await migrateLegacyAgentPrefs()
    expect(mockLogger.warn).toHaveBeenCalled()
  })

  it('does nothing without an old entry', async () => {
    await migrateLegacyAgentPrefs()
    expect(mockCommands.loadPreferences).not.toHaveBeenCalled()
  })
})
