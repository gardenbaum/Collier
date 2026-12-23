import { afterEach, describe, expect, it } from 'vitest'
import i18n from '@/i18n/config'
import { statusLabel, typeLabel } from './issue-labels'

describe('issue labels', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en')
  })

  it('translates built-in statuses and types into the active language', async () => {
    await i18n.changeLanguage('de')
    expect(statusLabel(i18n.t, 'in_progress')).toBe(
      i18n.t('beads.status.inProgress')
    )
    expect(statusLabel(i18n.t, 'in_progress')).not.toBe('in_progress')
    expect(typeLabel(i18n.t, 'task')).toBe(i18n.t('beads.type.task'))
    expect(statusLabel(i18n.t, 'pinned')).toBe('Angeheftet')
  })

  it('keeps custom statuses and unknown types as their raw bd name', () => {
    expect(statusLabel(i18n.t, 'review')).toBe('review')
    expect(typeLabel(i18n.t, 'spike')).toBe('Spike')
    expect(typeLabel(i18n.t, 'my-custom')).toBe('my-custom')
  })
})
