/**
 * An issue's `external_ref`: a link when it is a web address (GitHub
 * issues from `bd github sync` show as `owner/repo#12`), plain text
 * otherwise (`gh-12`, a Jira key, …).
 */
import { openUrl } from '@tauri-apps/plugin-opener'
import { useTranslation } from 'react-i18next'
import { githubIssueLabel } from '@/hooks/useGithub'
import { logger } from '@/lib/logger'

export function ExternalRef({ value }: { value: string }) {
  const { t } = useTranslation()
  if (!/^https:\/\//i.test(value)) return <>{value}</>
  const label = githubIssueLabel(value) ?? value
  return (
    <a
      href={value}
      data-testid="issue-external-ref"
      title={t('beads.issueDetail.openExternal', { label })}
      className="underline"
      onClick={event => {
        event.preventDefault()
        openUrl(value).catch((err: unknown) => {
          logger.error('opening an external ref failed', { err, value })
        })
      }}
    >
      {label}
    </a>
  )
}
