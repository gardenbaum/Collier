import { describe, it, expect, beforeEach } from 'vitest'
import { act, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { render } from '@/test/test-utils'
import { axeViolations } from '@/test/axe'
import { useUIStore } from '@/store/ui-store'
import { WelcomeTour } from './WelcomeTour'

describe('WelcomeTour', () => {
  beforeEach(() => {
    useUIStore.setState({ tourOpen: false })
  })

  it('stays closed until asked for', () => {
    render(<WelcomeTour />)
    expect(screen.queryByTestId('welcome-tour')).not.toBeInTheDocument()
  })

  it('walks through four steps and closes on Done', async () => {
    render(<WelcomeTour />)
    act(() => useUIStore.getState().setTourOpen(true))
    expect(await screen.findByText('Five areas')).toBeInTheDocument()
    expect(screen.getByText('Step 1 of 4')).toBeInTheDocument()
    expect(await axeViolations(document.body)).toEqual([])
    await userEvent.click(screen.getByTestId('tour-next'))
    expect(screen.getByText('Find anything')).toBeInTheDocument()
    await userEvent.click(screen.getByTestId('tour-back'))
    expect(screen.getByText('Five areas')).toBeInTheDocument()
    for (let i = 0; i < 3; i++)
      await userEvent.click(screen.getByTestId('tour-next'))
    expect(screen.getByText('Keyboard first')).toBeInTheDocument()
    expect(screen.getByTestId('tour-next')).toHaveTextContent('Done')
    await userEvent.click(screen.getByTestId('tour-next'))
    expect(useUIStore.getState().tourOpen).toBe(false)
  })

  it('can be skipped and starts at the first step again', async () => {
    render(<WelcomeTour />)
    act(() => useUIStore.getState().setTourOpen(true))
    await userEvent.click(await screen.findByTestId('tour-next'))
    await userEvent.keyboard('{Escape}')
    expect(useUIStore.getState().tourOpen).toBe(false)
    act(() => useUIStore.getState().setTourOpen(true))
    expect(await screen.findByText('Five areas')).toBeInTheDocument()
    await userEvent.click(screen.getByTestId('tour-skip'))
    expect(useUIStore.getState().tourOpen).toBe(false)
  })
})
