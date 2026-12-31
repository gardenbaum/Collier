/**
 * Unsaved input in the issue detail (Tempo-01 package 7): Cmd/Ctrl+W
 * asks before it closes a tab that holds some.
 *
 * A field counts once its value differs from what it held when it got
 * focus. A field that was saved and emptied (the comment box) or that
 * went away (an editor closed by Save or Cancel) no longer counts, so
 * no editor has to report its state.
 */
const atFocus = new WeakMap<Element, string>()

function isTextField(
  target: EventTarget | null
): target is HTMLInputElement | HTMLTextAreaElement {
  if (target instanceof HTMLTextAreaElement) return true
  if (!(target instanceof HTMLInputElement)) return false
  return ['text', 'search', 'url', 'email', ''].includes(target.type)
}

/** Remember the value a field holds when it gets focus. */
export function noteFocus(target: EventTarget | null): void {
  if (isTextField(target) && !atFocus.has(target)) {
    atFocus.set(target, target.value)
  }
}

/** Whether a text field under `root` holds input not saved yet. */
export function hasDraft(root: ParentNode | null): boolean {
  if (root === null) return false
  for (const field of root.querySelectorAll('input, textarea')) {
    if (!isTextField(field)) continue
    const before = atFocus.get(field)
    if (before !== undefined && field.value !== before) return true
  }
  return false
}

/**
 * The text field under `root` that has focus as a write starts: the
 * one that write saves (Enter in the assignee field, say). Other
 * fields keep their drafts.
 */
export function focusedField(root: ParentNode | null): Element | null {
  const active = document.activeElement
  if (root === null || !isTextField(active) || !root.contains(active)) {
    return null
  }
  return active
}

/** A write landed: what `field` holds now is saved. */
export function settleDraft(field: Element | null): void {
  if (isTextField(field) && atFocus.has(field)) {
    atFocus.set(field, field.value)
  }
}

/** The open detail (pane or drawer), if any. */
export function detailRoot(): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    '[data-testid="issue-detail-drawer"]'
  )
}
