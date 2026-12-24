import type { FieldChange, IssueType, UpdateInput } from '@/lib/bindings'
import type { IssuePriority } from '@/lib/tauri-bindings'

/**
 * The `bd update` input that brings `change.old` back, or null when
 * Collier can't (a closed status needs `bd close`, a title can't be
 * empty).
 */
export function restoreInput(change: FieldChange): UpdateInput | null {
  const old = change.old ?? null
  switch (change.field) {
    case 'title':
      return old ? { title: old } : null
    case 'description':
      return { description: old ?? '' }
    case 'assignee':
      return { assignee: old ?? '' }
    case 'priority': {
      if (old === null) return null
      const n = Number(old)
      return Number.isInteger(n) && n >= 0 && n <= 4
        ? { priority: n as IssuePriority }
        : null
    }
    case 'issue_type':
      return old ? { issueType: old as IssueType } : null
    case 'status':
      return old && old !== 'closed' ? { status: old } : null
  }
}
