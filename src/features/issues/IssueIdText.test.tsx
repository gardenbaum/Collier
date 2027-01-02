import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { IssueIdText } from './IssueIdText'

describe('IssueIdText', () => {
  it('keeps the part after the last dash whole and the full id as tooltip', () => {
    render(<IssueIdText id="com_example_webshop-ugrd.42" />)
    const id = screen.getByTestId('issue-id-text')
    expect(id).toHaveAttribute('title', 'com_example_webshop-ugrd.42')
    expect(id).toHaveTextContent('com_example_webshop-ugrd.42')
    const [prefix, suffix] = [...id.children]
    expect(prefix).toHaveTextContent('com_example_webshop-')
    expect(suffix).toHaveTextContent('ugrd.42')
    expect(prefix).toHaveStyle({ textOverflow: 'ellipsis' })
    expect(suffix).toHaveStyle({ flexShrink: '0' })
  })

  it('splits at the last dash of a dashed prefix', () => {
    render(<IssueIdText id="live-ws-000" />)
    const [prefix, suffix] = [...screen.getByTestId('issue-id-text').children]
    expect(prefix).toHaveTextContent('live-ws-')
    expect(suffix).toHaveTextContent('000')
  })

  it('shows an id without a dash as one part', () => {
    render(<IssueIdText id="plain" />)
    const parts = screen.getByTestId('issue-id-text').children
    expect(parts).toHaveLength(1)
    expect(parts[0]).toHaveTextContent('plain')
  })
})
