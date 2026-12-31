/**
 * MarkdownBody — the Markdown renderer behind `MarkdownText`, loaded
 * lazily so react-markdown and remark-gfm stay out of the initial
 * bundle. Renders an issue's free text as GitHub-flavoured Markdown.
 *
 * Agents write these fields in Markdown (headings, task lists,
 * tables, code). Raw HTML is skipped and images are shown as their
 * alt text, so an issue can't load remote content into the app.
 * Links open in the system browser instead of navigating the
 * webview.
 */
import type { CSSProperties, MouseEvent } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { openUrl } from '@tauri-apps/plugin-opener'
import { logger } from '@/lib/logger'
import { palette, radius, space, type } from '@/lib/design-tokens'

const EXTERNAL_LINK = /^(https?:|mailto:)/i

function openExternal(event: MouseEvent<HTMLAnchorElement>, href?: string) {
  event.preventDefault()
  if (!href || !EXTERNAL_LINK.test(href)) return
  openUrl(href).catch((err: unknown) => {
    logger.error('opening a link from an issue failed', { err, href })
  })
}

const components: Components = {
  a: ({ node: _node, href, children, ...rest }) => (
    <a
      {...rest}
      href={href}
      onClick={event => openExternal(event, href)}
      style={linkStyle}
    >
      {children}
    </a>
  ),
  img: ({ alt }) => <span>{alt}</span>,
  pre: ({ node: _node, ...rest }) => <pre {...rest} style={preStyle} />,
  code: ({ node: _node, ...rest }) => <code {...rest} style={codeStyle} />,
  table: ({ node: _node, ...rest }) => <table {...rest} style={tableStyle} />,
  th: ({ node: _node, ...rest }) => <th {...rest} style={cellStyle} />,
  td: ({ node: _node, ...rest }) => <td {...rest} style={cellStyle} />,
  blockquote: ({ node: _node, ...rest }) => (
    <blockquote {...rest} style={quoteStyle} />
  ),
}

export default function MarkdownBody({ text }: { text: string }) {
  return (
    <Markdown remarkPlugins={[remarkGfm]} skipHtml components={components}>
      {text}
    </Markdown>
  )
}

const linkStyle: CSSProperties = {
  color: palette.accentText,
  textDecoration: 'underline',
  cursor: 'pointer',
}

const codeStyle: CSSProperties = {
  fontFamily: type.fontFamily.mono,
  fontSize: '0.92em',
  background: palette.chip,
  borderRadius: radius.sm,
  padding: '0 3px',
}

const preStyle: CSSProperties = {
  background: palette.surfaceAlt,
  borderRadius: radius.md,
  padding: space[2],
  overflowX: 'auto',
  whiteSpace: 'pre',
}

const tableStyle: CSSProperties = {
  borderCollapse: 'collapse',
  display: 'block',
  overflowX: 'auto',
}

const cellStyle: CSSProperties = {
  border: `1px solid ${palette.border}`,
  padding: `2px ${space[2]}px`,
  textAlign: 'left',
}

const quoteStyle: CSSProperties = {
  borderLeft: `3px solid ${palette.borderStrong}`,
  margin: 0,
  paddingLeft: space[2],
  color: palette.textSecondary,
}
