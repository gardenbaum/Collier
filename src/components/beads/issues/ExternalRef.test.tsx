import { describe, it, expect, vi } from 'vitest'
import { fireEvent, screen } from '@testing-library/react'
import { render } from '@/test/test-utils'
import { ExternalRef } from './ExternalRef'

const { openUrl } = vi.hoisted(() => ({
  openUrl: vi.fn(() => Promise.resolve()),
}))
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl }))

describe('ExternalRef', () => {
  it('shows a GitHub issue as owner/repo#n and opens it', () => {
    render(<ExternalRef value="https://github.com/o/r/issues/3" />)
    const link = screen.getByTestId('issue-external-ref')
    expect(link).toHaveTextContent('o/r#3')
    fireEvent.click(link)
    expect(openUrl).toHaveBeenCalledWith('https://github.com/o/r/issues/3')
  })

  it('logs a link that fails to open', async () => {
    openUrl.mockImplementationOnce(() => Promise.reject(new Error('no')))
    render(<ExternalRef value="https://example.com/x" />)
    const link = screen.getByTestId('issue-external-ref')
    expect(link).toHaveTextContent('https://example.com/x')
    fireEvent.click(link)
    await Promise.resolve()
    expect(openUrl).toHaveBeenCalledWith('https://example.com/x')
  })

  it('keeps other refs as text', () => {
    render(<ExternalRef value="gh-12" />)
    expect(screen.queryByTestId('issue-external-ref')).toBeNull()
    expect(screen.getByText('gh-12')).toBeInTheDocument()
  })
})
