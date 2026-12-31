import { describe, it, expect, vi, afterEach } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { useElementWidth } from './use-element-width'

function Probe() {
  const [ref, width] = useElementWidth<HTMLDivElement>()
  return (
    <div ref={ref} data-testid="probe">
      {width}
    </div>
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('useElementWidth', () => {
  it('reports the observed width and stops observing on unmount', () => {
    let fire: ((w: number) => void) | undefined
    const disconnect = vi.fn()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: ResizeObserverCallback) {
          fire = w =>
            cb(
              [{ contentRect: { width: w } } as ResizeObserverEntry],
              this as unknown as ResizeObserver
            )
        }
        observe = vi.fn()
        disconnect = disconnect
      }
    )
    const { unmount } = render(<Probe />)
    expect(screen.getByTestId('probe')).toHaveTextContent('0')
    act(() => fire?.(480))
    expect(screen.getByTestId('probe')).toHaveTextContent('480')
    unmount()
    expect(disconnect).toHaveBeenCalled()
  })

  it('stays at 0 without ResizeObserver', () => {
    vi.stubGlobal('ResizeObserver', undefined)
    render(<Probe />)
    expect(screen.getByTestId('probe')).toHaveTextContent('0')
  })
})
