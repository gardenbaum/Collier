/**
 * Agent events worth a desktop notification (wave 2027 C6): a new
 * question for a person (`bd human`), a claim that became orphaned,
 * a gate that opened. Derived from the «Braucht dich» items, so the
 * rules are the same as there; only items that were not there on the
 * last evaluation count.
 */
import type { TFunction } from 'i18next'
import type { AttentionItem } from '@/lib/attention'

export type AgentNotificationMode = 'off' | 'background' | 'always'

type Notable = Extract<AttentionItem, { kind: 'human' | 'orphaned' | 'gate' }>

const NOTABLE = new Set(['human', 'orphaned', 'gate'])

function isNotable(item: AttentionItem): item is Notable {
  return NOTABLE.has(item.kind)
}

/** Keys of the notable items (`kind:id`). */
export function notableKeys(items: readonly AttentionItem[]): Set<string> {
  const keys = new Set<string>()
  for (const item of items) {
    if (isNotable(item)) keys.add(`${item.kind}:${item.issue.id}`)
  }
  return keys
}

/** Notable items whose key was not in `seen`. */
export function freshEvents(
  items: readonly AttentionItem[],
  seen: ReadonlySet<string>
): Notable[] {
  return items
    .filter(isNotable)
    .filter(item => !seen.has(`${item.kind}:${item.issue.id}`))
}

export function normalizeMode(
  value: string | null | undefined
): AgentNotificationMode {
  return value === 'off' || value === 'always' ? value : 'background'
}

/** Title and body of one notification for the fresh events. */
export function notificationText(
  t: TFunction,
  events: readonly Notable[]
): { title: string; body: string } {
  const [first] = events
  if (events.length === 1 && first !== undefined) {
    return {
      title: t(`agentNotifications.${first.kind}`),
      body: `${first.issue.id}: ${first.issue.title}`,
    }
  }
  const shown = events.slice(0, 3).map(e => `${e.issue.id}: ${e.issue.title}`)
  const more = events.length - shown.length
  return {
    title: t('agentNotifications.many', { count: events.length }),
    body:
      more > 0
        ? `${shown.join('\n')}\n${t('agentNotifications.more', { count: more })}`
        : shown.join('\n'),
  }
}
