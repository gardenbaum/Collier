import { describe, expect, it } from 'vitest'
import { groupAssignees, personOf } from './assignee-groups'

describe('assignee groups', () => {
  it('takes the person from the part before the last slash', () => {
    expect(personOf('Grace Hopper/00e8ac1a')).toBe('Grace Hopper')
    expect(personOf('alice')).toBe('alice')
    expect(personOf('/odd')).toBe('/odd')
  })

  it('groups identities under their person with the total', () => {
    const groups = groupAssignees([
      { assignee: 'bob', count: 2 },
      { assignee: 'Grace Hopper/57c5d574', count: 1 },
      { assignee: 'Grace Hopper', count: 87 },
      { assignee: 'Grace Hopper/00e8ac1a', count: 1 },
    ])
    expect(groups.map(g => [g.person, g.total])).toEqual([
      ['bob', 2],
      ['Grace Hopper', 89],
    ])
    expect(groups[1]?.identities.map(i => i.assignee)).toEqual([
      'Grace Hopper',
      'Grace Hopper/00e8ac1a',
      'Grace Hopper/57c5d574',
    ])
  })
})
