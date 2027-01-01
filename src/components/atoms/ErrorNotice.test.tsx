import { screen } from '@testing-library/react'
import { render } from '@/test/test-utils'
import userEvent from '@testing-library/user-event'
import { describe, it, expect, vi } from 'vitest'
import { axeViolations } from '@/test/axe'
import { ErrorNotice } from './ErrorNotice'
import { LoadingRows } from './LoadingRows'

describe('ErrorNotice', () => {
  it('announces the message as an alert without a retry button', async () => {
    render(<ErrorNotice data-testid="e">bd is not installed</ErrorNotice>)
    expect(screen.getByRole('alert')).toHaveTextContent('bd is not installed')
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(await axeViolations(document.body)).toEqual([])
  })

  it('offers «Try again» and disables it while retrying', async () => {
    const onRetry = vi.fn()
    const { rerender } = render(
      <ErrorNotice data-testid="e" onRetry={onRetry}>
        failed
      </ErrorNotice>
    )
    await userEvent.click(screen.getByTestId('e-retry'))
    expect(onRetry).toHaveBeenCalledOnce()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled()
    rerender(
      <ErrorNotice onRetry={onRetry} retrying className="m-4">
        failed
      </ErrorNotice>
    )
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDisabled()
    expect(screen.getByRole('alert').className).toContain('m-4')
  })
})

describe('LoadingRows', () => {
  it('is a named status with three placeholder rows by default', async () => {
    render(<LoadingRows data-testid="l" />)
    expect(screen.getByRole('status', { name: 'Loading…' })).toBeInTheDocument()
    expect(screen.getAllByTestId('loading-row')).toHaveLength(3)
    expect(await axeViolations(document.body)).toEqual([])
  })

  it('takes a row count and a label', () => {
    render(<LoadingRows rows={5} label="Reading gates" />)
    expect(
      screen.getByRole('status', { name: 'Reading gates' })
    ).toBeInTheDocument()
    expect(screen.getAllByTestId('loading-row')).toHaveLength(5)
  })
})
