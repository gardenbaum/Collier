/**
 * Issue table configuration — columns (shown, order, width), row
 * density and grouping of the issue list. Persisted locally
 * (localStorage `collier-issue-table`) and carried by saved views.
 * Every write goes through `normalizeTable`, so a stale or partial
 * config can never break the grid.
 */
import { create } from 'zustand'
import { devtools, persist } from 'zustand/middleware'
import {
  clampWidth,
  DEFAULT_TABLE,
  FIXED_COLUMNS,
  moveColumn,
  normalizeTable,
  type ColumnId,
  type RowDensity,
  type TableConfig,
  type TableGroup,
} from '@/lib/table-columns'

interface IssueTableState {
  table: TableConfig
  setTable: (table: Partial<TableConfig>) => void
  toggleColumn: (id: ColumnId) => void
  moveColumn: (id: ColumnId, step: -1 | 1) => void
  setWidth: (id: ColumnId, px: number) => void
  setDensity: (density: RowDensity) => void
  setGroupBy: (groupBy: TableGroup) => void
  reset: () => void
}

export const useIssueTableStore = create<IssueTableState>()(
  devtools(
    persist(
      set => {
        const update = (
          name: string,
          change: (table: TableConfig) => Partial<TableConfig>
        ) =>
          set(
            state => ({
              table: normalizeTable({ ...state.table, ...change(state.table) }),
            }),
            false,
            name
          )
        return {
          table: DEFAULT_TABLE,
          setTable: table =>
            set({ table: normalizeTable(table) }, false, 'setTable'),
          toggleColumn: id =>
            update('toggleColumn', table => {
              if (FIXED_COLUMNS.includes(id)) return {}
              return {
                hidden: table.hidden.includes(id)
                  ? table.hidden.filter(h => h !== id)
                  : [...table.hidden, id],
              }
            }),
          moveColumn: (id, step) =>
            update('moveColumn', table => ({
              order: moveColumn(table.order, id, step),
            })),
          setWidth: (id, px) =>
            update('setWidth', table => ({
              widths: { ...table.widths, [id]: clampWidth(px) },
            })),
          setDensity: density => update('setDensity', () => ({ density })),
          setGroupBy: groupBy => update('setGroupBy', () => ({ groupBy })),
          reset: () => set({ table: DEFAULT_TABLE }, false, 'reset'),
        }
      },
      {
        name: 'collier-issue-table',
        version: 1,
        merge: (persisted, current) => ({
          ...current,
          table: normalizeTable(
            (persisted as { table?: Partial<TableConfig> } | undefined)?.table
          ),
        }),
      }
    ),
    { name: 'issue-table-store' }
  )
)
