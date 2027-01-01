/**
 * Collier's read-only MCP server for agents (wave 2027 C7): start and
 * stop it from the preferences, start it again at launch when it was
 * on, and tell it what the person has open. Listener and tools:
 * `src-tauri/src/commands/mcp_server.rs`, protocol `beads/mcp.rs`.
 */
import { useEffect, useRef } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { AppPreferences, McpServerSettings } from '@/lib/bindings'
import { commands } from '@/lib/tauri-bindings'
import { logger } from '@/lib/logger'
import { usePreferences, useSavePreferences } from '@/services/preferences'
import { useWorkspaceStore } from '@/store/workspace-store'

export const DEFAULT_MCP_PORT = 47931
const statusKey = ['mcp-server-status'] as const

export function useMcpStatus() {
  return useQuery({
    queryKey: statusKey,
    queryFn: () => commands.mcpServerStatus(),
  })
}

/** Start or stop the server as `settings` says; keeps a new token. */
async function apply(
  preferences: AppPreferences,
  settings: McpServerSettings,
  save: (p: AppPreferences) => Promise<void>
) {
  if (!settings.enabled) {
    await commands.mcpServerStop()
    await save({ ...preferences, mcp_server: settings })
    return
  }
  const result = await commands.mcpServerStart(
    settings.port,
    settings.token ?? null
  )
  if (result.status === 'error') throw result.error
  const token = result.data.token ?? null
  await save({ ...preferences, mcp_server: { ...settings, token } })
}

export function useApplyMcpServer() {
  const queryClient = useQueryClient()
  const preferences = usePreferences().data
  const save = useSavePreferences()
  return useMutation({
    mutationFn: async (settings: McpServerSettings) => {
      if (!preferences) return
      await apply(preferences, settings, p => save.mutateAsync(p))
    },
    onSettled: () =>
      void queryClient.invalidateQueries({ queryKey: statusKey }),
  })
}

/** At launch: start the server when the preferences say it was on.
 *  Only the first load of the preferences counts: a later change
 *  (the person turning the server on) starts it through
 *  `useApplyMcpServer`, and a second start here would replace it. */
export function useMcpServerStartup() {
  const preferences = usePreferences().data
  const queryClient = useQueryClient()
  const started = useRef(false)
  useEffect(() => {
    if (started.current || preferences === undefined) return
    started.current = true
    const settings = preferences.mcp_server
    if (!settings?.enabled) return
    void commands
      .mcpServerStart(settings.port, settings.token ?? null)
      .then(result => {
        if (result.status === 'error') {
          logger.warn('MCP server did not start', { error: result.error })
        }
        void queryClient.invalidateQueries({ queryKey: statusKey })
      })
  }, [preferences, queryClient])
}

/** Tell the server which workspace, view and issue are open. Mounted
 *  in `App`, which stays while a workspace closes, so a closed
 *  workspace is reported as none. */
export function useMcpContext() {
  const workspace = useWorkspaceStore(s => s.repoPath)
  const view = useWorkspaceStore(s => s.activeView)
  const selectedIssue = useWorkspaceStore(s => s.selectedIssueId)
  useEffect(() => {
    void commands.mcpSetContext({ workspace, view, selectedIssue })
  }, [workspace, view, selectedIssue])
}
