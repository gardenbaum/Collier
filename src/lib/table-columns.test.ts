import { describe, expect, it } from 'vitest'
import type { IssueRow } from '@/lib/tauri-bindings'
import { issueRow } from '@/test/issue-rows'
import {
  clampWidth,
  DEFAULT_TABLE,
  fitColumns,
  groupRows,
  isDefaultTable,
  MAX_COLUMN_WIDTH,
  MIN_COLUMN_WIDTH,
  moveColumn,
  normalizeTable,
  visibleColumns,
  type TableConfig,
} from './table-columns'

const issue = (id: string, overrides: Partial<IssueRow> = {}): IssueRow =>
  issueRow({ id, title: id, ...overrides })

describe('table columns', () => {
  it('keeps the old six columns and width by default', () => {
    expect(visibleColumns(DEFAULT_TABLE)).toEqual([
      'id',
      'title',
      'status',
      'priority',
      'type',
      'assignee',
    ])
    expect(fitColumns(DEFAULT_TABLE, 0).template).toBe(
      '128px minmax(0, 1fr) 130px 96px 96px 140px'
    )
    expect(isDefaultTable(DEFAULT_TABLE)).toBe(true)
  })

  it('lets columns give way so the title stays readable', () => {
    // 128 + 130 + 96 + 96 + 140 = 590 px beside the title.
    expect(fitColumns(DEFAULT_TABLE, 900).columns).toHaveLength(6)
    expect(fitColumns(DEFAULT_TABLE, 700).columns).toEqual([
      'id',
      'title',
      'status',
      'priority',
      'type',
    ])
    const narrow = fitColumns(DEFAULT_TABLE, 400)
    expect(narrow.columns).toEqual(['id', 'title'])
    expect(narrow.template).toBe('128px minmax(0, 1fr)')
  })

  it('repairs a stored config', () => {
    const repaired = normalizeTable({
      order: ['status', 'bogus', 'status', 'id'] as never,
      hidden: ['id', 'type', 'type', 'nope'] as never,
      widths: {
        status: 9999,
        title: 50,
        priority: Number.NaN,
        bad: 3,
      } as never,
      density: 'tiny' as never,
      groupBy: 'weird' as never,
    })
    expect(repaired.order.slice(0, 3)).toEqual(['status', 'id', 'title'])
    expect(repaired.order).toHaveLength(8)
    expect(repaired.hidden).toEqual(['type'])
    expect(repaired.widths).toEqual({ status: MAX_COLUMN_WIDTH })
    expect(repaired.density).toBe('comfortable')
    expect(repaired.groupBy).toBe('none')
    expect(normalizeTable(undefined)).toEqual(DEFAULT_TABLE)
    expect(
      normalizeTable({ density: 'compact', groupBy: 'label' })
    ).toMatchObject({ density: 'compact', groupBy: 'label' })
  })

  it('clamps widths and moves columns within bounds', () => {
    expect(clampWidth(1)).toBe(MIN_COLUMN_WIDTH)
    expect(clampWidth(150.6)).toBe(151)
    const order = DEFAULT_TABLE.order
    expect(moveColumn(order, 'status', -1).slice(0, 3)).toEqual([
      'id',
      'status',
      'title',
    ])
    expect(moveColumn(order, 'id', -1)).toEqual(order)
    expect(moveColumn(order, 'updated', 1)).toEqual(order)
  })

  it('builds the template from visible columns and widths', () => {
    const table: TableConfig = {
      ...DEFAULT_TABLE,
      order: [
        'title',
        'id',
        'updated',
        'status',
        'priority',
        'type',
        'assignee',
        'parent',
      ],
      hidden: ['priority', 'type', 'assignee', 'parent'],
      widths: { id: 90 },
    }
    expect(fitColumns(table, 0).template).toBe(
      'minmax(0, 1fr) 90px 120px 130px'
    )
  })
})

describe('groupRows', () => {
  const issues = [
    issue('a', { status: 'in_progress', assignee: 'zoe', parent: 'e-1' }),
    issue('b', {
      status: 'custom',
      labels: [{ name: 'ui' }, { name: 'api' }] as never,
    }),
    issue('c', { assignee: 'amy' }),
  ]

  it('passes the issues through without a grouping', () => {
    expect(groupRows(issues, 'none', new Set())).toHaveLength(3)
  })

  it('orders status groups by the catalog, unknown ones after', () => {
    const rows = groupRows(issues, 'status', new Set(), ['open', 'in_progress'])
    expect(
      rows.map(r => (r.kind === 'group' ? `#${r.key}` : r.issue.id))
    ).toEqual(['#open', 'c', '#in_progress', 'a', '#custom', 'b'])
  })

  it('groups by assignee, epic and first label with "none" last', () => {
    const keys = (group: Parameters<typeof groupRows>[1]) =>
      groupRows(issues, group, new Set())
        .filter(r => r.kind === 'group')
        .map(r => (r.kind === 'group' ? r.key : ''))
    expect(keys('assignee')).toEqual(['amy', 'zoe', ''])
    expect(keys('epic')).toEqual(['e-1', ''])
    expect(keys('label')).toEqual(['api', ''])
  })

  it('hides the issues of a collapsed group', () => {
    const rows = groupRows(issues, 'epic', new Set(['']))
    expect(rows.map(r => r.kind)).toEqual(['group', 'issue', 'group'])
    expect(rows[2]).toMatchObject({ key: '', count: 2, collapsed: true })
  })
})
