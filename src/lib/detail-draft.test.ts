import { afterEach, describe, expect, it } from 'vitest'
import {
  detailRoot,
  focusedField,
  hasDraft,
  noteFocus,
  settleDraft,
} from './detail-draft'

afterEach(() => {
  document.body.innerHTML = ''
})

function detail(html: string): HTMLElement {
  document.body.innerHTML = `<section data-testid="issue-detail-drawer">${html}</section>`
  return detailRoot() as HTMLElement
}

describe('detail drafts', () => {
  it('has no root and no draft without a detail', () => {
    expect(detailRoot()).toBeNull()
    expect(hasDraft(null)).toBe(false)
    expect(focusedField(null)).toBeNull()
    settleDraft(null)
  })

  it('counts a field changed since it got focus', () => {
    const root = detail(
      '<textarea></textarea><input type="date" value="2026-01-01">'
    )
    const area = root.querySelector('textarea') as HTMLTextAreaElement
    const date = root.querySelector('input') as HTMLInputElement
    expect(hasDraft(root)).toBe(false)
    noteFocus(area)
    noteFocus(date)
    noteFocus(root)
    expect(hasDraft(root)).toBe(false)
    area.value = 'typed'
    date.value = '2026-02-02'
    expect(hasDraft(root)).toBe(true)
    // A second focus keeps the first value.
    noteFocus(area)
    expect(hasDraft(root)).toBe(true)
    area.value = ''
    expect(hasDraft(root)).toBe(false)
  })

  it('settles only the field a write saved', () => {
    const root = detail(
      '<input type="text" value="title"><textarea></textarea><select></select>'
    )
    const input = root.querySelector('input') as HTMLInputElement
    const area = root.querySelector('textarea') as HTMLTextAreaElement
    noteFocus(area)
    area.value = 'unsent comment'
    noteFocus(input)
    input.value = 'new title'
    input.focus()
    const saved = focusedField(root)
    expect(saved).toBe(input)
    settleDraft(saved)
    expect(hasDraft(root)).toBe(true)
    area.value = ''
    expect(hasDraft(root)).toBe(false)
    ;(root.querySelector('select') as HTMLSelectElement).focus()
    expect(focusedField(root)).toBeNull()
    expect(focusedField(document.createElement('div'))).toBeNull()
  })

  it('forgets an editor that went away', () => {
    const root = detail('<textarea></textarea>')
    const area = root.querySelector('textarea') as HTMLTextAreaElement
    noteFocus(area)
    area.value = 'draft'
    area.remove()
    expect(hasDraft(root)).toBe(false)
  })
})
