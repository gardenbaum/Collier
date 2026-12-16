/**
 * MarkdownText — shows an issue's free text (description, notes,
 * design, acceptance criteria) as GitHub-flavoured Markdown.
 *
 * The renderer (`MarkdownBody`) is a lazy chunk: react-markdown and
 * remark-gfm weigh about 55 KB gzipped and are only needed once an
 * issue is opened. Until the chunk is there, the text shows as
 * plain, wrapped text.
 */
import { lazy, Suspense, type CSSProperties } from 'react'
import { palette, type } from '@/lib/design-tokens'

const MarkdownBody = lazy(() => import('./MarkdownBody'))

export function MarkdownText({
  text,
  testId,
}: {
  text: string
  testId?: string
}) {
  return (
    <div data-testid={testId} className="collier-markdown" style={rootStyle}>
      <Suspense fallback={<span style={plainStyle}>{text}</span>}>
        <MarkdownBody text={text} />
      </Suspense>
    </div>
  )
}

const rootStyle: CSSProperties = {
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.sm,
  color: palette.textPrimary,
  width: '100%',
  overflowWrap: 'anywhere',
  lineHeight: 1.5,
}

const plainStyle: CSSProperties = { whiteSpace: 'pre-wrap' }
