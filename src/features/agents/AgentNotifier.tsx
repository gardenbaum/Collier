/**
 * AgentNotifier — sends a desktop notification when an agent needs a
 * person (wave 2027 C6): a new `bd human` question, a newly orphaned
 * claim, a newly opened gate. Watches the same «Braucht dich» items as
 * the sidebar counter, so it costs no extra bd call. The first
 * evaluation of a workspace only records what is there. The setting
 * (Preferences → General) picks off, only in the background (default)
 * or always.
 */
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useAttention } from '@/hooks/useAttention'
import {
  freshEvents,
  normalizeMode,
  notableKeys,
  notificationText,
} from '@/lib/agent-notifications'
import { logger } from '@/lib/logger'
import { commands } from '@/lib/tauri-bindings'
import { usePreferences } from '@/services/preferences'

export function AgentNotifier({ cwd }: { cwd: string }) {
  const { t } = useTranslation()
  const attention = useAttention(cwd)
  const mode = normalizeMode(usePreferences().data?.agent_notifications)
  const seen = useRef(new Map<string, Set<string>>())
  const { items, isLoading } = attention

  useEffect(() => {
    if (isLoading) return
    const before = seen.current.get(cwd)
    seen.current.set(cwd, notableKeys(items))
    if (before === undefined || mode === 'off') return
    const events = freshEvents(items, before)
    if (events.length === 0) return
    if (mode === 'background' && document.hasFocus()) return
    const { title, body } = notificationText(t, events)
    void commands.sendNativeNotification(title, body).then(result => {
      if (result.status === 'error') {
        logger.warn('agent notification failed', { error: result.error })
      }
    })
  }, [cwd, items, isLoading, mode, t])

  return null
}
