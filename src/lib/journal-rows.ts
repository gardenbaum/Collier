/** Rows of the Activity «History» tab: day headers, then entries. */
import type { JournalEntry } from '@/lib/bindings'

export type JournalRow =
  | { kind: 'day'; label: string; count: number }
  | { kind: 'entry'; entry: JournalEntry }

/** Day headers followed by their entries, newest first. */
export function journalRows(
  entries: readonly JournalEntry[],
  locale: string
): JournalRow[] {
  const rows: JournalRow[] = []
  let header: { kind: 'day'; label: string; count: number } | undefined
  for (const entry of entries) {
    const label = new Date(entry.at).toLocaleDateString(locale, {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
    })
    if (header === undefined || header.label !== label) {
      header = { kind: 'day', label, count: 0 }
      rows.push(header)
    }
    header.count += 1
    rows.push({ kind: 'entry', entry })
  }
  return rows
}
