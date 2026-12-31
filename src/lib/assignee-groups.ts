/**
 * Groups assignee identities by person for the sidebar (UI package 4).
 * Agents working for someone claim issues as «Name/<session>», so one
 * person can stand for a dozen rows; the sidebar shows the person once
 * with the total and folds the identities below.
 */
import type { AssigneeWithCount } from '@/lib/bindings'

export interface AssigneeGroup {
  /** The person: the part before the last `/`, or the whole name. */
  person: string
  /** Issues across all identities of the person. */
  total: number
  /** The identities, the bare name (if assigned) first. */
  identities: AssigneeWithCount[]
}

export function personOf(assignee: string): string {
  const slash = assignee.lastIndexOf('/')
  return slash > 0 ? assignee.slice(0, slash) : assignee
}

export function groupAssignees(
  list: readonly AssigneeWithCount[]
): AssigneeGroup[] {
  const groups = new Map<string, AssigneeGroup>()
  for (const entry of list) {
    const person = personOf(entry.assignee)
    const group = groups.get(person) ?? { person, total: 0, identities: [] }
    group.total += entry.count
    group.identities.push(entry)
    groups.set(person, group)
  }
  return [...groups.values()]
    .map(group => ({
      ...group,
      identities: group.identities.slice().sort((a, b) => {
        if (a.assignee === group.person) return -1
        if (b.assignee === group.person) return 1
        return a.assignee.localeCompare(b.assignee)
      }),
    }))
    .sort((a, b) => a.person.localeCompare(b.person))
}
