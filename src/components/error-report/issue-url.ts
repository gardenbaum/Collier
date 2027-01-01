const ISSUES_URL = 'https://github.com/gardenbaum/Collier/issues/new'
/** Longer reports go by clipboard: browsers cut long URLs. */
export const MAX_URL_BODY = 6000

export function issueUrl(title: string, report: string): string {
  const params = new URLSearchParams({ title })
  if (report.length <= MAX_URL_BODY) params.set('body', report)
  return `${ISSUES_URL}?${params.toString()}`
}
