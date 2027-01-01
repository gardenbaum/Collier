import { describe, it, expect } from 'vitest'
import type { TFunction } from 'i18next'
import type { AttentionItem } from '@/lib/attention'
import type { IssueRow } from '@/lib/tauri-bindings'
import {
  freshEvents,
  normalizeMode,
  notableKeys,
  notificationText,
} from './agent-notifications'

const row = (id: string) => ({ id, title: `Title ${id}` }) as IssueRow
const t = ((key: string, opts?: { count?: number }) =>
  opts?.count === undefined
    ? key
    : `${key}:${opts.count}`) as unknown as TFunction

const items: AttentionItem[] = [
  { kind: 'human', issue: row('a'), hours: 1 },
  { kind: 'orphaned', issue: row('b'), hours: 30 },
  { kind: 'blocked', issue: row('c'), days: 9 },
]

describe('agent notifications', () => {
  it('keys only the notable kinds and finds new ones', () => {
    expect([...notableKeys(items)]).toEqual(['human:a', 'orphaned:b'])
    const fresh = freshEvents(items, new Set(['human:a']))
    expect(fresh.map(e => e.issue.id)).toEqual(['b'])
    expect(freshEvents(items, notableKeys(items))).toEqual([])
  })

  it('reads the mode with background as default', () => {
    expect(normalizeMode(undefined)).toBe('background')
    expect(normalizeMode('always')).toBe('always')
    expect(normalizeMode('off')).toBe('off')
    expect(normalizeMode('weird')).toBe('background')
  })

  it('writes one or a summary notification', () => {
    const one = notificationText(t, freshEvents(items, new Set()).slice(0, 1))
    expect(one).toEqual({
      title: 'agentNotifications.human',
      body: 'a: Title a',
    })
    const many: AttentionItem[] = ['a', 'b', 'c', 'd', 'e'].map(id => ({
      kind: 'human',
      issue: row(id),
      hours: 0,
    }))
    const summary = notificationText(t, freshEvents(many, new Set()))
    expect(summary.title).toBe('agentNotifications.many:5')
    expect(summary.body.split('\n')).toEqual([
      'a: Title a',
      'b: Title b',
      'c: Title c',
      'agentNotifications.more:2',
    ])
    const two = notificationText(t, freshEvents(many.slice(0, 2), new Set()))
    expect(two.body).toBe('a: Title a\nb: Title b')
  })
})
