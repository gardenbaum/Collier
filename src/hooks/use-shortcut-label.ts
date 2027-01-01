import { usePlatform } from '@/hooks/use-platform'
import { formatKeys, shortcutKeys } from '@/lib/shortcuts'

/** Format shortcut keys (`Mod+K`) for this platform (⌘K or Ctrl+K). */
export function useFormatKeys(): (keys: string) => string {
  const mac = usePlatform() === 'macos'
  return keys => formatKeys(keys, mac)
}

/** The label of a shortcut from the catalog, for this platform. */
export function useShortcutLabel(id: string): string {
  const format = useFormatKeys()
  const keys = shortcutKeys(id)
  return keys === undefined ? '' : format(keys)
}
