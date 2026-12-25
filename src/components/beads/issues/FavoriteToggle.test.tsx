import { describe, it, expect, beforeEach } from 'vitest'
import { fireEvent, screen } from '@testing-library/react'
import { render } from '@/test/test-utils'
import { useFavoritesStore } from '@/store/favorites-store'
import { FavoriteToggle } from './FavoriteToggle'

describe('FavoriteToggle', () => {
  beforeEach(() => useFavoritesStore.setState({ byRepo: {} }))

  it('stars and unstars the issue, announcing the state', () => {
    render(<FavoriteToggle cwd="/r" issueId="x-1" />)
    const button = screen.getByTestId('issue-detail-favorite')
    expect(button).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(button)
    expect(button).toHaveAttribute('aria-pressed', 'true')
    expect(useFavoritesStore.getState().byRepo['/r']).toEqual(['x-1'])
    fireEvent.click(button)
    expect(button).toHaveAttribute('aria-pressed', 'false')
  })
})
