/** Date format of the issue detail. */

export function formatDate(iso: string): string {
  // ponytail: ISO strings round-trip cleanly through `new Date(…)`; the
  // toLocaleString defaults to the host's locale and 24h time. Cheap
  // and dependency-free.
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString()
}
