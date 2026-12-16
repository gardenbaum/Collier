import { describe, it, expect } from 'vitest'
import type { Issue } from '@/lib/bindings'
import {
  activityForDelete,
  activityForUpsert,
  collapseActivity,
  diffIssue,
  MERGE_WINDOW_MS,
  type ActivityEntry,
} from './activity'

function issue(overrides: Partial<Issue> = {}): Issue {
  return {
    id: 'c-1',
    title: 'Sample',
    status: 'open',
    priority: 'P2',
    issue_type: 'task',
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
    labels: [],
    ...overrides,
  }
}

describe('diffIssue', () => {
  it('reports scalar, label and text changes', () => {
    const changes = diffIssue(
      issue({ labels: [{ name: 'ui' }, { name: 'old' }], assignee: null }),
      issue({
        status: 'in_progress',
        priority: 1 as unknown as Issue['priority'],
        assignee: 'alice',
        labels: [{ name: 'ui' }, { name: 'new' }],
        notes: 'n',
      })
    )
    expect(changes).toEqual([
      { field: 'status', from: 'open', to: 'in_progress' },
      { field: 'priority', from: 'P2', to: 'P1' },
      { field: 'assignee', from: null, to: 'alice' },
      { field: 'labels', added: ['new'], removed: ['old'] },
      { field: 'details', names: ['notes'] },
    ])
  })

  it('treats missing, null and empty values as equal', () => {
    expect(
      diffIssue(issue({ assignee: '' }), issue({ assignee: undefined }))
    ).toEqual([])
  })
})

describe('activityForUpsert', () => {
  it('returns null for an unchanged re-send', () => {
    expect(activityForUpsert(issue(), issue(), 1, false)).toBeNull()
  })

  it('reports an update without visible changes when updated_at moved', () => {
    const entry = activityForUpsert(
      issue(),
      issue({ updated_at: '2026-12-02T00:00:00Z' }),
      1,
      false
    )
    expect(entry).toMatchObject({ kind: 'updated', changes: [] })
  })

  it('reports a creation when there is no previous version', () => {
    expect(activityForUpsert(undefined, issue(), 1, true)?.kind).toBe('created')
  })

  it('names a deleted issue by its last known title', () => {
    expect(activityForDelete('c-1', issue({ title: 'Gone' }), 1).title).toBe(
      'Gone'
    )
    expect(activityForDelete('c-9', undefined, 1).title).toBe('c-9')
  })
})

function update(
  at: number,
  changes: ActivityEntry['changes'],
  issueId = 'c-1'
): ActivityEntry {
  return {
    key: `${issueId}:${at}`,
    issueId,
    title: 'Sample',
    kind: 'updated',
    at,
    changes,
  }
}

describe('collapseActivity', () => {
  const base = 10 * MERGE_WINDOW_MS

  it('merges changes to one issue within the window (newest first input)', () => {
    const collapsed = collapseActivity([
      update(base + 2000, [
        { field: 'status', from: 'in_progress', to: 'closed' },
      ]),
      update(base + 1000, [
        { field: 'status', from: 'open', to: 'in_progress' },
        { field: 'labels', added: ['a'], removed: [] },
      ]),
    ])
    expect(collapsed).toHaveLength(1)
    expect(collapsed[0]?.at).toBe(base + 2000)
    expect(collapsed[0]?.changes).toEqual([
      { field: 'status', from: 'open', to: 'closed' },
      { field: 'labels', added: ['a'], removed: [] },
    ])
  })

  it('drops a merged group whose changes cancel out', () => {
    expect(
      collapseActivity([
        update(base + 2, [{ field: 'status', from: 'closed', to: 'open' }]),
        update(base + 1, [{ field: 'status', from: 'open', to: 'closed' }]),
      ])
    ).toEqual([])
  })

  it('keeps entries apart across issues, windows and deletions', () => {
    const entries = [
      update(base + 3 * MERGE_WINDOW_MS, [
        { field: 'title', from: 'a', to: 'b' },
      ]),
      update(base + MERGE_WINDOW_MS, [{ field: 'title', from: 'x', to: 'a' }]),
      update(
        base + MERGE_WINDOW_MS - 1,
        [{ field: 'title', from: 'p', to: 'q' }],
        'c-2'
      ),
      { ...update(base, []), kind: 'deleted' as const },
    ]
    expect(collapseActivity(entries)).toHaveLength(4)
  })

  it('keeps a creation followed by edits as one "created" entry', () => {
    const collapsed = collapseActivity([
      update(base + 1, [{ field: 'status', from: 'open', to: 'closed' }]),
      { ...update(base, []), kind: 'created' as const },
    ])
    expect(collapsed).toEqual([
      expect.objectContaining({ kind: 'created', changes: [] }),
    ])
  })

  it('merges label and detail changes, keeping one-sided fields', () => {
    const collapsed = collapseActivity([
      update(base + 2, [
        { field: 'labels', added: ['b'], removed: ['a'] },
        { field: 'details', names: ['notes'] },
      ]),
      update(base + 1, [
        { field: 'labels', added: ['a'], removed: ['b'] },
        { field: 'details', names: ['description'] },
        { field: 'priority', from: 'P2', to: 'P1' },
      ]),
    ])
    expect(collapsed[0]?.changes).toEqual([
      { field: 'details', names: ['description', 'notes'] },
      { field: 'priority', from: 'P2', to: 'P1' },
    ])
  })

  it('keeps net label changes over several edits', () => {
    const collapsed = collapseActivity([
      update(base + 3, [{ field: 'labels', added: ['c'], removed: [] }]),
      update(base + 2, [{ field: 'labels', added: [], removed: ['x'] }]),
      update(base + 1, [{ field: 'labels', added: ['a'], removed: [] }]),
    ])
    expect(collapsed[0]?.changes).toEqual([
      { field: 'labels', added: ['a', 'c'], removed: ['x'] },
    ])
  })

  it('keeps merged updates that changed only fields the feed does not show', () => {
    expect(
      collapseActivity([update(base + 2, []), update(base + 1, [])])
    ).toEqual([expect.objectContaining({ kind: 'updated', changes: [] })])
    expect(
      collapseActivity([
        update(base + 3, [{ field: 'status', from: 'closed', to: 'open' }]),
        update(base + 2, []),
        update(base + 1, [{ field: 'status', from: 'open', to: 'closed' }]),
      ])
    ).toHaveLength(1)
  })
})
