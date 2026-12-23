import type { TFunction } from 'i18next'

/**
 * i18n keys for the built-in bd statuses. Custom statuses (from
 * `bd config set status.custom`, listed by `bd statuses --json`) have
 * no entry and are shown with their raw bd name.
 */
const BUILTIN_STATUS_LABEL_KEYS: Readonly<Record<string, string>> = {
  open: 'beads.status.open',
  in_progress: 'beads.status.inProgress',
  blocked: 'beads.status.blocked',
  deferred: 'beads.status.deferred',
  closed: 'beads.status.closed',
  pinned: 'beads.status.pinned',
  hooked: 'beads.status.hooked',
}

/** i18n keys for the built-in bd issue types. */
const BUILTIN_TYPE_LABEL_KEYS: Readonly<Record<string, string>> = {
  bug: 'beads.type.bug',
  feature: 'beads.type.feature',
  task: 'beads.type.task',
  epic: 'beads.type.epic',
  chore: 'beads.type.chore',
  decision: 'beads.type.decision',
  gate: 'beads.type.gate',
  spike: 'beads.type.spike',
  story: 'beads.type.story',
  milestone: 'beads.type.milestone',
  molecule: 'beads.type.molecule',
  message: 'beads.type.message',
  event: 'beads.type.event',
  other: 'beads.type.other',
}

/** Translated label for a bd status; custom statuses keep their raw name. */
export function statusLabel(t: TFunction, status: string): string {
  const key = BUILTIN_STATUS_LABEL_KEYS[status]
  return key ? t(key) : status
}

/** Translated label for a bd issue type; unknown types keep their raw name. */
export function typeLabel(t: TFunction, type: string): string {
  const key = BUILTIN_TYPE_LABEL_KEYS[type]
  return key ? t(key) : type
}
