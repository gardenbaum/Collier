/**
 * "In progress, untouched for …" — hours below two days, whole days
 * from there on. Shared by «Braucht dich» and the Agents view.
 */
import type { TFunction } from 'i18next'

export function formatUntouched(t: TFunction, hours: number): string {
  if (hours < 48) return t('beads.untouched.hours', { count: hours })
  return t('beads.untouched.days', { count: Math.floor(hours / 24) })
}
