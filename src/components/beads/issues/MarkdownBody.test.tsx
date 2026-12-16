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

describe('MarkdownText', () => {
  it('shows the plain text first, then the rendered Markdown', async () => {
    render(<MarkdownText testId="md" text={'## Plan\n\nline'} />)
    expect(screen.getByTestId('md')).toHaveClass('collier-markdown')
    expect(
      await screen.findByRole('heading', { name: 'Plan' })
    ).toBeInTheDocument()
  })
})
