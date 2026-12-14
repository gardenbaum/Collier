import { Plus } from 'lucide-react'
import { useUIStore } from '@/store/ui-store'
import { useWorkspaceStore } from '@/store/workspace-store'
import type { AppCommand } from './types'

/**
 * Issue commands. `create-issue` backs the page-header "New issue"
 * button and the command palette: it opens `IssueCreateForm`, which
 * `MainWindowContent` mounts while `createIssueOpen` is true.
 */
export const issueCommands: AppCommand[] = [
  {
    id: 'create-issue',
    labelKey: 'commands.createIssue.label',
    descriptionKey: 'commands.createIssue.description',
    icon: Plus,
    group: 'issues',
    keywords: ['new', 'create', 'issue', 'add', 'bead'],

    execute: () => {
      useUIStore.getState().setCreateIssueOpen(true)
    },

    isAvailable: () => useWorkspaceStore.getState().repoPath !== null,
  },
]
