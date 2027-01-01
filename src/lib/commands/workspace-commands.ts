import { FolderInput, FolderOpen, FolderX } from 'lucide-react'
import i18n from '@/i18n/config'
import { useUIStore } from '@/store/ui-store'
import { useWorkspaceStore } from '@/store/workspace-store'
import { closeWorkspace, pickWorkspaceFolder } from '@/lib/workspace-actions'
import type { AppCommand } from './types'

const hasWorkspace = () => useWorkspaceStore.getState().repoPath !== null

/**
 * Workspace commands: open another Beads folder, jump to a known
 * workspace (opens the title-bar switcher), or close the current one.
 */
export const workspaceCommands: AppCommand[] = [
  {
    id: 'workspace-open-folder',
    labelKey: 'commands.workspaceOpenFolder.label',
    descriptionKey: 'commands.workspaceOpenFolder.description',
    icon: FolderInput,
    group: 'workspace',
    keywords: ['workspace', 'project', 'folder', 'open', 'add', 'repo'],
    shortcut: 'Mod+O',
    execute: async context => {
      try {
        await pickWorkspaceFolder()
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        context.showToast(i18n.t('workspace.openFailed', { message }), 'error')
      }
    },
  },
  {
    id: 'workspace-switch',
    labelKey: 'commands.workspaceSwitch.label',
    descriptionKey: 'commands.workspaceSwitch.description',
    icon: FolderOpen,
    group: 'workspace',
    keywords: ['workspace', 'project', 'switch', 'change', 'recent', 'repo'],
    shortcut: 'Mod+Shift+O',
    execute: () => {
      useUIStore.getState().setWorkspaceSwitcherOpen(true)
    },
    isAvailable: hasWorkspace,
  },
  {
    id: 'workspace-close',
    labelKey: 'commands.workspaceClose.label',
    descriptionKey: 'commands.workspaceClose.description',
    icon: FolderX,
    group: 'workspace',
    keywords: ['workspace', 'project', 'close', 'start'],
    execute: () => {
      closeWorkspace()
    },
    isAvailable: hasWorkspace,
  },
]
