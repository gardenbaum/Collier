/**
 * Configurable issue table (Collier wave «Mensch und Agenten im
 * Blick», package 4): which columns the list shows, in which order
 * and width, the row density and the grouping. Pure helpers; the
 * persisted state lives in `issue-table-store`, and saved views carry
 * a copy.
 */
import type { IssueRow } from '@/lib/tauri-bindings'

export type ColumnId =
  | 'id'
  | 'title'
  | 'status'
  | 'priority'
  | 'type'
  | 'assignee'
  | 'parent'
  | 'updated'

export const ALL_COLUMNS: readonly ColumnId[] = [
  'id',
  'title',
  'status',
  'priority',
  'type',
  'assignee',
  'parent',
  'updated',
]

/** Always shown: the id carries the selection box, the title the row. */
export const FIXED_COLUMNS: readonly ColumnId[] = ['id', 'title']

/** Default widths in px; the title takes the remaining space. */
export const DEFAULT_WIDTHS: Record<ColumnId, number> = {
  id: 128,
  title: 0,
  status: 130,
  priority: 96,
  type: 96,
  assignee: 140,
  parent: 128,
  updated: 120,
}

export const MIN_COLUMN_WIDTH = 60
export const MAX_COLUMN_WIDTH = 480

export type RowDensity = 'compact' | 'comfortable'

export const ROW_HEIGHTS: Record<RowDensity, number> = {
  compact: 32,
  comfortable: 40,
}

export type TableGroup = 'none' | 'status' | 'assignee' | 'epic' | 'label'

export const TABLE_GROUPS: readonly TableGroup[] = [
  'none',
  'status',
  'assignee',
  'epic',
  'label',
]

export interface TableConfig {
  order: ColumnId[]
  hidden: ColumnId[]
  widths: Partial<Record<ColumnId, number>>
  density: RowDensity
  groupBy: TableGroup
}

export const DEFAULT_TABLE: TableConfig = {
  order: [...ALL_COLUMNS],
  hidden: ['parent', 'updated'],
  widths: {},
  density: 'comfortable',
  groupBy: 'none',
}

const isColumn = (value: unknown): value is ColumnId =>
  typeof value === 'string' &&
  (ALL_COLUMNS as readonly string[]).includes(value)

export function clampWidth(px: number): number {
  return Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, Math.round(px)))
}

/**
 * A complete, valid config from whatever was stored (an older
 * version, a saved view, a hand-edited localStorage): every column
 * once in `order`, fixed columns never hidden, widths clamped.
 */
export function normalizeTable(
  input: Partial<TableConfig> | undefined
): TableConfig {
  const order: ColumnId[] = []
  for (const id of input?.order ?? []) {
    if (isColumn(id) && !order.includes(id)) order.push(id)
  }
  for (const id of ALL_COLUMNS) if (!order.includes(id)) order.push(id)
  const hidden = (input?.hidden ?? DEFAULT_TABLE.hidden).filter(
    (id, i, all) =>
      isColumn(id) && !FIXED_COLUMNS.includes(id) && all.indexOf(id) === i
  )
  const widths: Partial<Record<ColumnId, number>> = {}
  for (const [id, px] of Object.entries(input?.widths ?? {})) {
    if (
      isColumn(id) &&
      id !== 'title' &&
      typeof px === 'number' &&
      Number.isFinite(px)
    ) {
      widths[id] = clampWidth(px)
    }
  }
  const density =
    input?.density === 'compact' ? 'compact' : DEFAULT_TABLE.density
  const groupBy = TABLE_GROUPS.includes(input?.groupBy as TableGroup)
    ? (input?.groupBy as TableGroup)
    : DEFAULT_TABLE.groupBy
  return { order, hidden, widths, density, groupBy }
}

export function isDefaultTable(config: TableConfig): boolean {
  return (
    JSON.stringify(normalizeTable(config)) === JSON.stringify(DEFAULT_TABLE)
  )
}

export function visibleColumns(config: TableConfig): ColumnId[] {
  return config.order.filter(id => !config.hidden.includes(id))
}

export function columnWidth(config: TableConfig, id: ColumnId): number {
  return config.widths[id] ?? DEFAULT_WIDTHS[id]
}

/** The title keeps at least this much room before columns give way. */
export const TITLE_MIN_WIDTH = 220

/**
 * Columns that give way, first to last, when the list is too narrow
 * for them and a readable title (the detail pane open beside it).
 */
const FIT_DROP_ORDER: readonly ColumnId[] = [
  'updated',
  'parent',
  'assignee',
  'type',
  'priority',
  'status',
]

/**
 * The visible columns that fit `width` px with at least
 * `TITLE_MIN_WIDTH` left for the title, and their grid template.
 * Width 0 (not measured yet) keeps every visible column.
 */
export function fitColumns(
  config: TableConfig,
  width: number
): { columns: ColumnId[]; template: string } {
  let columns = visibleColumns(config)
  const used = () =>
    columns.reduce(
      (sum, id) => sum + (id === 'title' ? 0 : columnWidth(config, id)),
      0
    )
  if (width > 0) {
    for (const id of FIT_DROP_ORDER) {
      if (width - used() >= TITLE_MIN_WIDTH) break
      columns = columns.filter(c => c !== id)
    }
  }
  const template = columns
    .map(id =>
      id === 'title' ? 'minmax(0, 1fr)' : `${columnWidth(config, id)}px`
    )
    .join(' ')
  return { columns, template }
}

/** `order` with `id` moved one step left (-1) or right (+1). */
export function moveColumn(
  order: readonly ColumnId[],
  id: ColumnId,
  step: -1 | 1
): ColumnId[] {
  const from = order.indexOf(id)
  const to = from + step
  if (from === -1 || to < 0 || to >= order.length) return [...order]
  const next = [...order]
  next.splice(from, 1)
  next.splice(to, 0, id)
  return next
}

export type TableRow =
  | { kind: 'group'; key: string; count: number; collapsed: boolean }
  | { kind: 'issue'; issue: IssueRow }

function groupKey(issue: IssueRow, groupBy: TableGroup): string {
  switch (groupBy) {
    case 'status':
      return issue.status
    case 'assignee':
      return issue.assignee?.trim() ?? ''
    case 'epic':
      return issue.parent ?? ''
    case 'label': {
      const names = issue.labels.map(l => l.name).sort()
      return names[0] ?? ''
    }
    default:
      return ''
  }
}

/**
 * The rows the list renders: the issues as they are without a
 * grouping, else a header row per group followed by its issues
 * (none for a collapsed group). Issues keep their sorted order
 * within a group. Groups follow `statusOrder` for statuses and the
 * name otherwise; the "none" group comes last. With label grouping
 * an issue sits under its first label (alphabetically), so every
 * issue appears exactly once.
 */
export function groupRows(
  issues: readonly IssueRow[],
  groupBy: TableGroup,
  collapsed: ReadonlySet<string>,
  statusOrder: readonly string[] = []
): TableRow[] {
  if (groupBy === 'none') {
    return issues.map(issue => ({ kind: 'issue', issue }))
  }
  const groups = new Map<string, IssueRow[]>()
  for (const issue of issues) {
    const key = groupKey(issue, groupBy)
    const group = groups.get(key)
    if (group) group.push(issue)
    else groups.set(key, [issue])
  }
  const rank = (key: string) => {
    const i = statusOrder.indexOf(key)
    return i === -1 ? Number.POSITIVE_INFINITY : i
  }
  const sorted = [...groups.entries()].sort(([a], [b]) => {
    if (a === '') return 1
    if (b === '') return -1
    if (groupBy === 'status' && rank(a) !== rank(b)) {
      return rank(a) < rank(b) ? -1 : 1
    }
    return a.localeCompare(b)
  })
  const rows: TableRow[] = []
  for (const [key, list] of sorted) {
    const isCollapsed = collapsed.has(key)
    rows.push({
      kind: 'group',
      key,
      count: list.length,
      collapsed: isCollapsed,
    })
    if (!isCollapsed) {
      for (const issue of list) rows.push({ kind: 'issue', issue })
    }
  }
  return rows
}
