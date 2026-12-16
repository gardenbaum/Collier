import { beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_TABLE } from '@/lib/table-columns'
import { useIssueTableStore } from './issue-table-store'

const table = () => useIssueTableStore.getState().table

beforeEach(() => useIssueTableStore.getState().reset())

describe('issue-table-store', () => {
  it('toggles optional columns but never the fixed ones', () => {
    const s = useIssueTableStore.getState()
    s.toggleColumn('updated')
    expect(table().hidden).not.toContain('updated')
    s.toggleColumn('status')
    expect(table().hidden).toContain('status')
    s.toggleColumn('title')
    expect(table().hidden).not.toContain('title')
  })

  it('moves columns, clamps widths and sets density and grouping', () => {
    const s = useIssueTableStore.getState()
    s.moveColumn('assignee', -1)
    expect(table().order.indexOf('assignee')).toBe(4)
    s.setWidth('status', 10)
    expect(table().widths.status).toBe(60)
    s.setDensity('compact')
    s.setGroupBy('epic')
    expect(table()).toMatchObject({ density: 'compact', groupBy: 'epic' })
    s.setTable({ groupBy: 'label' })
    expect(table()).toMatchObject({ groupBy: 'label', density: 'comfortable' })
    s.reset()
    expect(table()).toEqual(DEFAULT_TABLE)
  })

  it('repairs what it loads from storage', async () => {
    localStorage.setItem(
      'collier-issue-table',
      JSON.stringify({
        state: {
          table: { order: ['type'], hidden: ['id'], density: 'compact' },
        },
        version: 1,
      })
    )
    await useIssueTableStore.persist.rehydrate()
    expect(table().order[0]).toBe('type')
    expect(table().hidden).toEqual([])
    expect(table().density).toBe('compact')
    localStorage.removeItem('collier-issue-table')
  })
})
