import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { useNearViewport } from './use-near-viewport'

type Callback = (entries: { isIntersecting: boolean }[]) => void
const observers: { callback: Callback; observed: Element[] }[] = []

class FakeObserver {
  observed: Element[] = []
  constructor(public callback: Callback) {
    observers.push(this)
  }
  observe(element: Element) {
    this.observed.push(element)
  }
  disconnect() {
    this.observed = []
  }
}

function Probe() {
  const [open, setOpen] = useState(false)
  const [ref, near] = useNearViewport<HTMLDivElement>('issue-1')
  return (
    <>
      <button onClick={() => setOpen(true)}>open</button>
      <span data-testid="near">{String(near)}</span>
      {open ? <div ref={ref} data-testid="body" /> : null}
    </>
  )
}

describe('useNearViewport', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    observers.length = 0
  })

  it('observes a body that mounts after the first render', () => {
    vi.stubGlobal('IntersectionObserver', FakeObserver)
    render(<Probe />)
    expect(screen.getByTestId('near')).toHaveTextContent('false')
    expect(observers.flatMap(o => o.observed)).toHaveLength(0)

    act(() => {
      screen.getByText('open').click()
    })
    const body = screen.getByTestId('body')
    const observer = observers.find(o => o.observed.includes(body))
    expect(observer).toBeDefined()

    act(() => {
      observer?.callback([{ isIntersecting: true }])
    })
    expect(screen.getByTestId('near')).toHaveTextContent('true')
  })
})
