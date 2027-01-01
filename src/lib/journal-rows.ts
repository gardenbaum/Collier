/** Rows of the Activity «History» and «Agent log» tabs: day headers, then entries. */

export type DayRow<E> =
  { kind: 'day'; label: string; count: number } | { kind: 'entry'; entry: E }

/** Day headers followed by their entries, in the given (newest first) order. */
export function dayRows<E>(
  entries: readonly E[],
  locale: string,
  at: (entry: E) => string
): DayRow<E>[] {
  const rows: DayRow<E>[] = []
  let header: { kind: 'day'; label: string; count: number } | undefined
  for (const entry of entries) {
    const label = new Date(at(entry)).toLocaleDateString(locale, {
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
