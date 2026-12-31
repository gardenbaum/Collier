/**
 * `collier://issue/<id>[?repo=<path>]` links: build them, and open
 * their target.
 *
 * A link with `repo` switches to that workspace first, but only if it
 * is one the user already knows (recent workspaces or bd's registry,
 * the same list as the title-bar switcher). An unknown path is shown
 * as an error instead: a link from a chat or a web page must not make
 * Collier run bd in an arbitrary folder.
 */
import { toast } from 'sonner'
import i18n from '@/i18n/config'
import type { DeepLinkTarget } from '@/lib/bindings'
import { commands } from '@/lib/tauri-bindings'
import { logger } from '@/lib/logger'
import { openWorkspace } from '@/lib/workspace-actions'
import { useWorkspaceStore } from '@/store/workspace-store'

/** The link that opens issue `issueId` of the workspace at `repo`. */
export function issueLink(issueId: string, repo: string): string {
  return `collier://issue/${encodeURIComponent(issueId)}?repo=${encodeURIComponent(repo)}`
}

/** Whether `repo` is a workspace the user has opened or bd lists. */
async function isKnownWorkspace(repo: string): Promise<boolean> {
  const result = await commands.listWorkspaces(
    useWorkspaceStore.getState().repoPath
  )
  if (result.status === 'error') {
    logger.warn('listWorkspaces failed', { error: result.error })
    return false
  }
  return result.data.some(entry => entry.path === repo)
}

/** Bumped per link, so a slower earlier link can't select its issue. */
let latestLink = 0

/**
 * Open `target`. Returns `false` when it has to wait: a link without
 * `repo` while no workspace is open.
 */
export async function openDeepLinkTarget(
  target: DeepLinkTarget
): Promise<boolean> {
  const link = ++latestLink
  const { repoPath, openIssue } = useWorkspaceStore.getState()
  const repo = target.repo ?? null
  if (repo === null) {
    if (repoPath === null) return false
    openIssue(target.issue_id)
    return true
  }
  if (repo !== repoPath) {
    if (!(await isKnownWorkspace(repo))) {
      toast.error(i18n.t('deepLink.unknownWorkspace', { path: repo }))
      return true
    }
    await openWorkspace(repo)
  }
  // Between the awaits the user may have switched workspace or a newer
  // link may have arrived: then this issue belongs elsewhere.
  const now = useWorkspaceStore.getState()
  if (link === latestLink && now.repoPath === repo) {
    now.openIssue(target.issue_id)
  }
  return true
}
