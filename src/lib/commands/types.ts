import type { LucideIcon } from 'lucide-react'

export interface AppCommand {
  id: string
  /** Translation key for the command label (e.g., 'commands.showLeftSidebar.label') */
  labelKey: string
  /** Translation key for the command description (e.g., 'commands.showLeftSidebar.description') */
  descriptionKey?: string
  icon?: LucideIcon
  group?: string
  keywords?: string[]
  execute: (context: CommandContext, args?: CommandArgs) => void | Promise<void>
  isAvailable?: (context: CommandContext, args?: CommandArgs) => boolean
  /** Platform-neutral keys (`Mod+B`), formatted by `formatKeys`. */
  shortcut?: string
}

/**
 * Optional target of a command. Issue commands default to the issue
 * open in the detail drawer; a button that acts on a specific issue
 * (a drawer button, an epic row's "Add child") passes it explicitly.
 */
export interface CommandArgs {
  /** Issue the command acts on. */
  issueId?: string
  /** Parent preselected in the "New issue" dialog. */
  parentId?: string
}

export interface CommandContext {
  // Preferences
  openPreferences: () => void

  // Notifications
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void
}
