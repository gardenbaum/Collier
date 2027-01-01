/**
 * Every keyboard shortcut Collier handles (wave 2027 B2), for the
 * shortcuts overview (`?`) and the labels in the command palette,
 * menus and buttons. The handlers themselves live where the keys are
 * read (`use-keyboard-shortcuts`, `use-keyboard-navigation`,
 * `useIssueTabs`, `use-history-navigation`, `CommandPalette`); a test
 * keeps this list in step with them.
 *
 * Keys are written platform-neutrally: `Mod` is ⌘ on macOS and Ctrl
 * elsewhere, parts joined with `+` (`Mod+Shift+O`).
 */

export type ShortcutGroup = 'general' | 'navigation' | 'list' | 'tabs'

export interface Shortcut {
  id: string
  keys: string
  group: ShortcutGroup
  /** Under `shortcuts.items.<id>` in the locales. */
  labelKey: string
}

const item = (id: string, keys: string, group: ShortcutGroup): Shortcut => ({
  id,
  keys,
  group,
  labelKey: `shortcuts.items.${id}`,
})

export const SHORTCUTS: readonly Shortcut[] = [
  item('palette', 'Mod+K', 'general'),
  item('shortcuts', '?', 'general'),
  item('newIssue', 'Mod+N', 'general'),
  item('settings', 'Mod+,', 'general'),
  item('openFolder', 'Mod+O', 'general'),
  item('switchWorkspace', 'Mod+Shift+O', 'general'),
  item('sidebar', 'Mod+B', 'navigation'),
  item('areas', 'Mod+Shift+1…5', 'navigation'),
  item('savedViews', 'Alt+1…9', 'navigation'),
  item('back', 'Mod+[', 'navigation'),
  item('forward', 'Mod+]', 'navigation'),
  item('search', '/', 'navigation'),
  item('split', 'Mod+\\', 'navigation'),
  item('splitFocus', 'Mod+Alt+Left / Right', 'navigation'),
  item('rows', 'J / K', 'list'),
  item('open', 'Enter', 'list'),
  item('epics', 'H / L', 'list'),
  item('star', 'S', 'list'),
  item('detail', 'Mod+.', 'list'),
  item('pane', 'F6', 'list'),
  item('escape', 'Escape', 'list'),
  item('pin', 'Mod+Enter', 'tabs'),
  item('tab', 'Mod+1…9', 'tabs'),
  item('nextTab', 'Ctrl+Tab', 'tabs'),
  item('closeTab', 'Mod+W', 'tabs'),
  item('reopenTab', 'Mod+Shift+T', 'tabs'),
]

export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  'general',
  'navigation',
  'list',
  'tabs',
]

const MAC_SYMBOLS: Record<string, string> = {
  Mod: '⌘',
  Shift: '⇧',
  Alt: '⌥',
  Ctrl: '⌃',
}

const ARROWS: Record<string, string> = {
  Left: '←',
  Right: '→',
  Up: '↑',
  Down: '↓',
}

/** One chord (`Mod+Shift+O`) as the platform writes it. */
function formatChord(chord: string, mac: boolean): string {
  // `Mod++` is never used; split on `+` that joins two parts.
  const parts = chord.split('+').map(part => ARROWS[part] ?? part)
  if (mac) {
    const modifiers = parts.slice(0, -1).map(p => MAC_SYMBOLS[p] ?? p)
    return [...modifiers, parts.at(-1)].join('')
  }
  return parts.map(p => (p === 'Mod' ? 'Ctrl' : p)).join('+')
}

/**
 * `Mod+Shift+O` → `⌘⇧O` on macOS, `Ctrl+Shift+O` elsewhere.
 * Alternatives separated by ` / ` are formatted one by one.
 */
export function formatKeys(keys: string, mac: boolean): string {
  return keys
    .split(' / ')
    .map(chord => formatChord(chord, mac))
    .join(' / ')
}

export function shortcutKeys(id: string): string | undefined {
  return SHORTCUTS.find(s => s.id === id)?.keys
}
