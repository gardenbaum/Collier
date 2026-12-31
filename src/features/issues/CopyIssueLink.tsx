/**
 * CopyIssueLink — copies the `collier://issue/<id>?repo=<path>` link
 * of the open issue, to paste into a chat, a note or another issue.
 */
import type { CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Link } from 'lucide-react'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { issueLink } from '@/lib/deep-link'
import { formatError } from '@/lib/error-format'
import { logger } from '@/lib/logger'
import { palette } from '@/lib/design-tokens'

export function CopyIssueLink({
  cwd,
  issueId,
}: {
  cwd: string
  issueId: string
}) {
  const { t } = useTranslation()
  const label = t('beads.issueDetail.copyLink')

  const copy = async (): Promise<void> => {
    try {
      await writeText(issueLink(issueId, cwd))
      toast.success(t('beads.issueDetail.linkCopied'))
    } catch (error) {
      logger.error('copying the issue link failed', { error })
      toast.error(formatError(error, t('beads.common.updateFailed')))
    }
  }

  return (
    <button
      type="button"
      data-testid="issue-detail-copy-link"
      aria-label={label}
      title={label}
      onClick={() => void copy()}
      style={buttonStyle}
    >
      <Link className="size-3" aria-hidden />
    </button>
  )
}

const buttonStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  padding: 2,
  marginLeft: 4,
  border: 'none',
  background: 'transparent',
  color: palette.textMuted,
  cursor: 'pointer',
  verticalAlign: 'middle',
}
