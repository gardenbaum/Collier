import type { IssuePriority } from '@/lib/tauri-bindings'

/** The display label of a priority: 0 → "P0" … 4 → "P4". */
export const priorityToLabel = (p: IssuePriority): string => `P${p}`
