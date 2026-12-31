/**
 * The issue's properties in the detail header, as a two-column grid of
 * label and value (UI package 2). It replaces a mono line of bare
 * badges and dates in the header and the second, read-only list of the
 * same fields below the description: each property now shows once,
 * labelled, and the editable ones (status, priority, assignee) are
 * edited right where they are read.
 */
import type { CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import type { Issue } from '@/lib/bindings'
import { palette, space, type } from '@/lib/design-tokens'
import { typeLabel } from '@/lib/issue-labels'
import { DependencyBadge } from './badges/DependencyBadge'
import { ScheduleBadge } from './badges/ScheduleBadge'
import { TypeIcon } from './badges/TypeIcon'
import { ExternalRef } from './ExternalRef'
import {
  InlineAssigneeEdit,
  InlinePriorityEdit,
  InlineStatusEdit,
} from './InlineIssueEdit'
import { formatDate } from './issue-date'

export function IssuePropertyGrid({
  cwd,
  issue,
}: {
  cwd: string
  issue: Issue
}) {
  const { t } = useTranslation()
  const field = (key: string) => t(`beads.issueDetail.fields.${key}`)
  return (
    <div style={wrapperStyle}>
      <dl data-testid="issue-property-grid" style={gridStyle}>
        <dt style={labelStyle}>{field('status')}</dt>
        <dd style={valueStyle}>
          <InlineStatusEdit cwd={cwd} issue={issue} withLabel />
        </dd>
        <dt style={labelStyle}>{field('priority')}</dt>
        <dd style={valueStyle}>
          <InlinePriorityEdit cwd={cwd} issue={issue} />
        </dd>
        <dt style={labelStyle}>{field('type')}</dt>
        <dd style={valueStyle}>
          <TypeIcon type={issue.issue_type} />
          <span>{typeLabel(t, issue.issue_type)}</span>
        </dd>
        <dt style={labelStyle}>{field('assignee')}</dt>
        <dd style={valueStyle}>
          <InlineAssigneeEdit cwd={cwd} issue={issue} />
        </dd>
        {issue.owner ? (
          <>
            <dt style={labelStyle}>{field('owner')}</dt>
            <dd style={valueStyle}>{issue.owner}</dd>
          </>
        ) : null}
        <dt style={labelStyle}>{field('created')}</dt>
        <dd style={dateStyle}>{formatDate(issue.created_at)}</dd>
        {issue.updated_at ? (
          <>
            <dt style={labelStyle}>{field('updated')}</dt>
            <dd style={dateStyle}>{formatDate(issue.updated_at)}</dd>
          </>
        ) : null}
        {issue.closed_at ? (
          <>
            <dt style={labelStyle}>{field('closed')}</dt>
            <dd style={dateStyle}>{formatDate(issue.closed_at)}</dd>
          </>
        ) : null}
        {issue.external_ref ? (
          <>
            <dt style={labelStyle}>{field('externalRef')}</dt>
            <dd style={valueStyle}>
              <ExternalRef value={issue.external_ref} />
            </dd>
          </>
        ) : null}
      </dl>
      <div style={chipsStyle}>
        <DependencyBadge
          blockedBy={issue.dependency_count ?? 0}
          blocks={issue.dependent_count ?? 0}
          variant="header"
        />
        <ScheduleBadge issue={issue} variant="header" />
      </div>
    </div>
  )
}

const wrapperStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: space[2],
}

const gridStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'max-content minmax(0, 1fr)',
  columnGap: space[4],
  rowGap: space[1],
  alignItems: 'center',
  margin: 0,
}

const labelStyle: CSSProperties = {
  margin: 0,
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.xs,
  color: palette.textMuted,
}

const valueStyle: CSSProperties = {
  margin: 0,
  minWidth: 0,
  display: 'flex',
  alignItems: 'center',
  gap: space[1],
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.sm,
  color: palette.textPrimary,
  overflowWrap: 'anywhere',
}

const dateStyle: CSSProperties = {
  ...valueStyle,
  fontVariantNumeric: 'tabular-nums',
  color: palette.textSecondary,
}

const chipsStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: space[2],
}
