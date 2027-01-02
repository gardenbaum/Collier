/**
 * An issue ID that fits one line in a narrow cell (UI package 3). Long
 * workspace prefixes (`com_example_webshop-ugrd.42`) used to wrap onto a
 * second line or lose their end to the ellipsis, and the end is the
 * part that tells two issues apart. The prefix up to the last `-`
 * shrinks with an ellipsis; the suffix always stays whole. The full ID
 * is the tooltip.
 */
import type { CSSProperties } from 'react'

/** Splits after the last `-`: `["com_example_webshop-", "ugrd.42"]`. */
function splitIssueId(id: string): [string, string] {
  const dash = id.lastIndexOf('-')
  if (dash <= 0 || dash === id.length - 1) return ['', id]
  return [id.slice(0, dash + 1), id.slice(dash + 1)]
}

export function IssueIdText({
  id,
  style,
}: {
  id: string
  style?: CSSProperties
}) {
  const [prefix, suffix] = splitIssueId(id)
  return (
    <span
      data-testid="issue-id-text"
      title={id}
      style={{ ...containerStyle, ...style }}
    >
      {prefix ? <span style={prefixStyle}>{prefix}</span> : null}
      <span style={suffixStyle}>{suffix}</span>
    </span>
  )
}

const containerStyle: CSSProperties = {
  display: 'inline-flex',
  minWidth: 0,
  maxWidth: '100%',
  // A column narrower than prefix minimum plus suffix clips here
  // instead of painting into the next column.
  overflow: 'hidden',
  whiteSpace: 'nowrap',
}

const prefixStyle: CSSProperties = {
  minWidth: '2ch',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
}

const suffixStyle: CSSProperties = {
  flexShrink: 0,
}
