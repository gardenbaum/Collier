import { describe, it, expect, vi, afterEach } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { VirtualRows } from './VirtualRows'

interface Item {
  id: string
  title: string
}

const items = (count: number, prefix = 'r'): Item[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `${prefix}-${i + 1}`,
    title: i % 7 === 0 ? 'A long title '.repeat(20) : `Row ${i + 1}`,
  }))

function List({ rows, hold = false }: { rows: Item[]; hold?: boolean }) {
  return (
    <VirtualRows
      testid="rows"
      rows={rows}
      rowKey={row => row.id}
      estimate={row => (row.title.length > 40 ? 60 : 30)}
      holdReadingPoint={hold}
      renderRow={row => <div data-testid={`row-${row.id}`}>{row.title}</div>}
    />
  )
}

const mounted = () => screen.queryAllByTestId(/^row-/).length

function scrollTo(top: number) {
  const scroller = screen.getByTestId('rows')
  // jsdom has no layout: report the virtual height as scrollHeight.
  Object.defineProperty(scroller, 'scrollHeight', {
    configurable: true,
    get: () =>
      parseInt((scroller.firstElementChild as HTMLElement).style.height),
  })
  Object.defineProperty(scroller, 'scrollTop', {
    configurable: true,
    get: () => top,
  })
  fireEvent.scroll(scroller)
}

afterEach(() => {
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo')
})

describe('VirtualRows', () => {
  it('mounts a window of 1000 rows and reaches the last one', async () => {
    render(<List rows={items(1000)} />)
    expect(screen.getByTestId('rows')).toHaveAttribute('data-total', '1000')
    expect(mounted()).toBeGreaterThan(0)
    expect(mounted()).toBeLessThan(80)
    scrollTo(1000 * 40)
    expect(await screen.findByTestId('row-r-1000')).toBeInTheDocument()
    expect(mounted()).toBeLessThan(80)
  })

  it('renders nothing for an empty list', () => {
    render(<List rows={[]} />)
    expect(mounted()).toBe(0)
    expect(screen.getByTestId('rows')).toHaveAttribute('data-total', '0')
  })

  it('keeps the reading point when rows are inserted above it', async () => {
    const calls: number[] = []
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
      configurable: true,
      value: (options: { top?: number }) => calls.push(options.top ?? 0),
    })
    const rows = items(300)
    const { rerender } = render(<List rows={rows} hold />)
    scrollTo(3000)
    await screen.findAllByTestId(/^row-r-1\d\d$/)
    calls.length = 0
    rerender(<List rows={[...items(5, 'new'), ...rows]} hold />)
    // The view scrolled down by the height of the five new rows, so
    // the row under the reader stays put.
    expect(calls.some(top => top > 3000)).toBe(true)
  })

  it('shows new rows when the reader is at the top', () => {
    const calls: number[] = []
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
      configurable: true,
      value: (options: { top?: number }) => calls.push(options.top ?? 0),
    })
    const rows = items(50)
    const { rerender } = render(<List rows={rows} hold />)
    rerender(<List rows={[...items(5, 'new'), ...rows]} hold />)
    expect(calls.every(top => top === 0)).toBe(true)
    expect(screen.getByTestId('row-new-1')).toBeInTheDocument()
  })

  it('calls the row renderer only for mounted rows', () => {
    const renderRow = vi.fn((row: Item) => <div>{row.id}</div>)
    render(
      <VirtualRows
        testid="rows"
        rows={items(500)}
        rowKey={row => row.id}
        estimate={() => 30}
        renderRow={renderRow}
      />
    )
    const rendered = new Set(renderRow.mock.calls.map(call => call[0].id))
    expect(rendered.size).toBeLessThan(80)
  })
})
