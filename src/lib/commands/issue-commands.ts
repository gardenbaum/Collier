import {
  CircleCheck,
  ListPlus,
  Plus,
  RotateCcw,
  Tags,
  Trash2,
  UserCheck,
} from 'lucide-react'
import type { Issue } from '@/lib/bindings'
import { queryClient } from '@/lib/query-client'
import { useUIStore, type IssueActionKind } from '@/store/ui-store'
import { useWorkspaceStore } from '@/store/workspace-store'
import type { AppCommand, CommandArgs } from './types'

/**
 * Issue commands.
 *
 * `create-issue` backs the page-header "New issue" button and the
 * command palette: it opens `IssueCreateForm`, which
 * `MainWindowContent` mounts while `createIssueOpen` is true.
 * `create-child-issue` opens the same dialog with a parent preselected
 * (the epic view's "Add child" button passes the epic).
 *
 * The drawer actions (claim, close, reopen, delete, labels) act on the
 * issue open in the detail drawer, or on `args.issueId`. They hand the
 * request to the drawer through `useUIStore.requestIssueAction`: the
 * drawer owns the confirmation forms and the pending/error state, so
 * the drawer buttons and the palette behave the same (Collier-0c0).
 */

const hasWorkspace = () => useWorkspaceStore.getState().repoPath !== null

/** The issue a drawer command targets: explicit, else the open one. */
function targetIssueId(args?: CommandArgs): string | null {
  return args?.issueId ?? useWorkspaceStore.getState().selectedIssueId
}

/** Cached detail of the target issue, if the drawer has loaded it. */
function targetIssue(args?: CommandArgs): Issue | undefined {
  const cwd = useWorkspaceStore.getState().repoPath
  const id = targetIssueId(args)
  if (cwd === null || id === null) return undefined
  return queryClient.getQueryData<Issue>(['beads', 'show', cwd, id])
}

/** Drawer commands need a workspace and an issue to act on. */
function hasTarget(args?: CommandArgs): boolean {
  return hasWorkspace() && targetIssueId(args) !== null
}

function request(kind: IssueActionKind, args?: CommandArgs): void {
  const id = targetIssueId(args)
  if (id === null) return
  // The drawer renders the issue it acts on; open it if a palette
  // command targets another one.
  const workspace = useWorkspaceStore.getState()
  if (workspace.selectedIssueId !== id) workspace.openIssue(id)
  useUIStore.getState().requestIssueAction(kind, id)
}

export const issueCommands: AppCommand[] = [
  {
    id: 'create-issue',
    labelKey: 'commands.createIssue.label',
    descriptionKey: 'commands.createIssue.description',
    icon: Plus,
    group: 'issues',
    shortcut: 'Mod+N',
    keywords: ['new', 'create', 'issue', 'add', 'bead'],

    execute: () => {
      useUIStore.getState().setCreateIssueOpen(true)
    },

    isAvailable: hasWorkspace,
  },
  {
    id: 'create-child-issue',
    labelKey: 'commands.createChildIssue.label',
    descriptionKey: 'commands.createChildIssue.description',
    icon: ListPlus,
    group: 'issues',
    keywords: ['child', 'subtask', 'sub-issue', 'epic', 'parent', 'add'],
    execute: (_context, args) => {
      const parent = args?.parentId ?? targetIssueId(args)
      if (parent === null) return
      useUIStore.getState().setCreateIssueOpen(true, parent)
    },
    isAvailable: (_context, args) =>
      hasWorkspace() && (args?.parentId !== undefined || hasTarget(args)),
  },
  {
    id: 'claim-issue',
    labelKey: 'commands.claimIssue.label',
    descriptionKey: 'commands.claimIssue.description',
    icon: UserCheck,
    group: 'issues',
    keywords: ['claim', 'take', 'assign', 'start', 'in progress'],
    execute: (_context, args) => request('claim', args),
    isAvailable: (_context, args) => {
      if (!hasTarget(args)) return false
      const status = targetIssue(args)?.status
      return status !== 'closed' && status !== 'in_progress'
    },
  },
  {
    id: 'close-issue',
    labelKey: 'commands.closeIssue.label',
    descriptionKey: 'commands.closeIssue.description',
    icon: CircleCheck,
    group: 'issues',
    keywords: ['close', 'done', 'finish', 'resolve'],
    execute: (_context, args) => request('close', args),
    isAvailable: (_context, args) =>
      hasTarget(args) && targetIssue(args)?.status !== 'closed',
  },
  {
    id: 'reopen-issue',
    labelKey: 'commands.reopenIssue.label',
    descriptionKey: 'commands.reopenIssue.description',
    icon: RotateCcw,
    group: 'issues',
    keywords: ['reopen', 'open', 'undo close'],
    execute: (_context, args) => request('reopen', args),
    isAvailable: (_context, args) => {
      if (!hasTarget(args)) return false
      // Not loaded yet: let the drawer decide when it handles it.
      const status = targetIssue(args)?.status
      return status === undefined || status === 'closed'
    },
  },
  {
    id: 'delete-issue',
    labelKey: 'commands.deleteIssue.label',
    descriptionKey: 'commands.deleteIssue.description',
    icon: Trash2,
    group: 'issues',
    keywords: ['delete', 'remove', 'destroy'],
    execute: (_context, args) => request('delete', args),
    isAvailable: (_context, args) => hasTarget(args),
  },
  {
    id: 'edit-issue-labels',
    labelKey: 'commands.editIssueLabels.label',
    descriptionKey: 'commands.editIssueLabels.description',
    icon: Tags,
    group: 'issues',
    keywords: ['label', 'tag', 'add label', 'remove label'],
    execute: (_context, args) => request('labels', args),
    isAvailable: (_context, args) => hasTarget(args),
  },
]
