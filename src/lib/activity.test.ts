import { describe, it, expect } from 'vitest'
import {
  activityFromRecord,
  collapseActivity,
  MERGE_WINDOW_MS,
  type ActivityEntry,
} from './activity'

describe('activityFromRecord', () => {
  it('keeps the Rust record and fills missing scalar ends with null', () => {
    const entry = activityFromRecord(
      {
        issueId: 'c-1',
        title: 'Sample',
        kind: 'updated',
        changes: [
          { field: 'assignee', to: 'alice' },
          { field: 'status', from: 'open', to: null },
          { field: 'labels', added: ['new'], removed: ['old'] },
          { field: 'details', names: ['notes'] },
        ],
      },
      5
    )
    expect(entry).toMatchObject({
      issueId: 'c-1',
      kind: 'updated',
      at: 5,
      changes: [
        { field: 'assignee', from: null, to: 'alice' },
        { field: 'status', from: 'open', to: null },
        { field: 'labels', added: ['new'], removed: ['old'] },
        { field: 'details', names: ['notes'] },
      ],
    })
  })

  it('gives every entry its own key', () => {
    const record = {
      issueId: 'c-1',
      title: 'Gone',
      kind: 'deleted' as const,
      changes: [],
    }
    expect(activityFromRecord(record, 1).key).not.toBe(
      activityFromRecord(record, 1).key
    )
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
