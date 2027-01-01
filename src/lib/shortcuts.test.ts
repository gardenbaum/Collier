import { describe, it, expect } from 'vitest'
import en from '../../locales/en.json'
import de from '../../locales/de.json'
import fr from '../../locales/fr.json'
import { issueCommands } from '@/lib/commands/issue-commands'
import { navigationCommands } from '@/lib/commands/navigation-commands'
import { notificationCommands } from '@/lib/commands/notification-commands'
import { syncCommands } from '@/lib/commands/sync-commands'
import { windowCommands } from '@/lib/commands/window-commands'
import { workspaceCommands } from '@/lib/commands/workspace-commands'
import {
  formatKeys,
  SHORTCUTS,
  SHORTCUT_GROUPS,
  shortcutKeys,
} from './shortcuts'

describe('formatKeys', () => {
  it('writes ⌘ and symbols on macOS, Ctrl+ elsewhere', () => {
    expect(formatKeys('Mod+Shift+O', true)).toBe('⌘⇧O')
    expect(formatKeys('Mod+Shift+O', false)).toBe('Ctrl+Shift+O')
    expect(formatKeys('Mod+Alt+Left / Right', true)).toBe('⌘⌥← / →')
    expect(formatKeys('Mod+Alt+Left / Right', false)).toBe('Ctrl+Alt+← / →')
    expect(formatKeys('Ctrl+Tab', true)).toBe('⌃Tab')
    expect(formatKeys('J / K', false)).toBe('J / K')
    expect(formatKeys('?', true)).toBe('?')
  })
})

describe('SHORTCUTS', () => {
  it('has unique ids, known groups and a label in every language', () => {
    const ids = SHORTCUTS.map(s => s.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const s of SHORTCUTS) {
      expect(SHORTCUT_GROUPS).toContain(s.group)
      for (const locale of [en, de, fr] as Record<string, unknown>[]) {
        expect(locale[s.labelKey], `${s.labelKey}`).toEqual(expect.any(String))
      }
    }
    for (const group of SHORTCUT_GROUPS)
      expect(en).toHaveProperty([`shortcuts.groups.${group}`])
    expect(shortcutKeys('palette')).toBe('Mod+K')
    expect(shortcutKeys('nope')).toBeUndefined()
  })

  it('lists every key a palette command advertises', () => {
    const listed = new Set(SHORTCUTS.map(s => s.keys))
    for (const command of [
      ...issueCommands,
      ...navigationCommands,
      ...notificationCommands,
      ...syncCommands,
      ...windowCommands,
      ...workspaceCommands,
    ]) {
      if (command.shortcut === undefined) continue
      expect(listed, command.id).toContain(command.shortcut)
    }
  })
})
