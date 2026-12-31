import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import MarkdownBody from './MarkdownBody'
import { MarkdownText } from './MarkdownText'

const openUrl = vi.fn((_url: string) => Promise.resolve())
vi.mock('@tauri-apps/plugin-opener', () => ({
  openUrl: (url: string) => openUrl(url),
}))

beforeEach(() => {
  openUrl.mockClear()
})

describe('MarkdownBody', () => {
  it('renders GitHub-flavoured Markdown', () => {
    const { container } = render(
      <MarkdownBody
        text={
          '## Plan\n\n- [x] done\n- [ ] open\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n`code`'
        }
      />
    )
    expect(screen.getByRole('heading', { name: 'Plan' })).toBeInTheDocument()
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(2)
    expect(screen.getByRole('table')).toBeInTheDocument()
    expect(container.querySelector('code')?.textContent).toBe('code')
  })

  it('opens web links in the system browser, not the webview', () => {
    render(<MarkdownBody text="[docs](https://example.com/x)" />)
    const link = screen.getByRole('link', { name: 'docs' })
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    fireEvent(link, event)
    expect(event.defaultPrevented).toBe(true)
    expect(openUrl).toHaveBeenCalledWith('https://example.com/x')
  })

  it('ignores links that are not web or mail links', () => {
    render(<MarkdownBody text="[local](relative/path)" />)
    fireEvent.click(screen.getByRole('link', { name: 'local' }))
    expect(openUrl).not.toHaveBeenCalled()
  })

  it('logs when the browser cannot be opened', async () => {
    openUrl.mockRejectedValueOnce(new Error('denied'))
    render(<MarkdownBody text="<https://example.com>" />)
    fireEvent.click(screen.getByRole('link'))
    await Promise.resolve()
    expect(openUrl).toHaveBeenCalledTimes(1)
  })

  it('shows images as alt text and skips raw HTML', () => {
    const { container } = render(
      <MarkdownBody
        text={
          '![diagram](https://example.com/a.png)\n\n<b>raw</b> text\n\n> quoted'
        }
      />
    )
    expect(container.querySelector('img')).toBeNull()
    expect(container.textContent).toContain('diagram')
    expect(container.querySelector('b')).toBeNull()
    expect(container.querySelector('blockquote')).not.toBeNull()
  })
})

describe('MarkdownBody with hostile text', () => {
  // Issue text comes from agents and synced remotes, so it is
  // untrusted. These cases pin the guarantees the renderer gives.
  it.each([
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'vbscript:msgbox(1)',
    'data:text/html,<script>alert(1)</script>',
    'file:///etc/passwd',
  ])('drops the unsafe link target %s', href => {
    render(<MarkdownBody text={`[click](${href})`} />)
    const link = screen.getByText('click').closest('a')
    expect(link?.getAttribute('href') ?? '').toBe('')
    if (link) fireEvent.click(link)
    expect(openUrl).not.toHaveBeenCalled()
  })

  it('drops unsafe reference-style link targets too', () => {
    render(<MarkdownBody text={'[click][x]\n\n[x]: javascript:alert(1)'} />)
    const link = screen.getByText('click').closest('a')
    expect(link?.getAttribute('href') ?? '').toBe('')
  })

  it('renders no script, frame, style, form or event handler from raw HTML', () => {
    const { container } = render(
      <MarkdownBody
        text={[
          '<script>alert(1)</script>',
          '<iframe src="https://example.com"></iframe>',
          '<style>body{display:none}</style>',
          '<form action="https://example.com"><input name="x"></form>',
          '<img src=x onerror="alert(1)">',
          '<a href="javascript:alert(1)" onclick="alert(1)">x</a>',
          '<svg onload="alert(1)"></svg>',
        ].join('\n\n')}
      />
    )
    for (const tag of ['script', 'iframe', 'style', 'form', 'img', 'svg']) {
      expect(container.querySelector(tag)).toBeNull()
    }
    const handlers = [...container.querySelectorAll('*')].flatMap(el =>
      [...el.attributes].filter(a => a.name.startsWith('on'))
    )
    expect(handlers).toHaveLength(0)
  })

  it('keeps HTML inside code as text', () => {
    const { container } = render(
      <MarkdownBody
        text={'`<script>x</script>`\n\n```\n<iframe></iframe>\n```'}
      />
    )
    expect(container.querySelector('script')).toBeNull()
    expect(container.querySelector('iframe')).toBeNull()
    expect(container.textContent).toContain('<script>x</script>')
  })

  it('prefixes ids taken from the text so they cannot clobber app elements', () => {
    const { container } = render(
      <MarkdownBody text={'text[^root]\n\n[^root]: note'} />
    )
    // `footnote-label` is a fixed id from remark-rehype, not taken
    // from the text; every id built from the text gets the prefix.
    const ids = [...container.querySelectorAll('[id]')]
      .map(el => el.id)
      .filter(id => id !== 'footnote-label')
    expect(ids).toEqual(['user-content-fnref-root', 'user-content-fn-root'])
  })

  it('renders a very large text in reasonable time', () => {
    const text = Array.from(
      { length: 2000 },
      (_, i) => `- item ${i} with **bold** and [link](https://example.com/${i})`
    ).join('\n')
    const start = performance.now()
    const { container } = render(<MarkdownBody text={text} />)
    expect(container.querySelectorAll('li')).toHaveLength(2000)
    expect(performance.now() - start).toBeLessThan(5000)
  })
})

describe('MarkdownText', () => {
  it('shows the plain text first, then the rendered Markdown', async () => {
    render(<MarkdownText testId="md" text={'## Plan\n\nline'} />)
    expect(screen.getByTestId('md')).toHaveClass('collier-markdown')
    expect(
      await screen.findByRole('heading', { name: 'Plan' })
    ).toBeInTheDocument()
  })
})
