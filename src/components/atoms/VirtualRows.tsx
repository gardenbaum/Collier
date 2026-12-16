/**
 * VirtualRows — a scrolling column of rows of mixed kinds (group
 * headers, entries) where only the visible window plus overscan is
 * mounted (Collier-Native-01, E03). Rows are measured, so multi-line
 * titles and headers of different heights need no fixed row height.
 *
 * `holdReadingPoint` keeps the row under the reader in place when
 * rows are inserted above it (newest-first feeds such as the activity
 * log): at the very top new rows appear, further down the reading
 * point does not move.
 */
import { useRef, useState, type ReactNode } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { measureOr, observeRectWithFallback } from '@/lib/virtual'
import { cn } from '@/lib/utils'

export interface VirtualRowsProps<T> {
  rows: readonly T[]
  /** Stable key per row (an issue id, a group name). */
  rowKey: (row: T) => string
  /** Height in px used until the row is measured. */
  estimate: (row: T) => number
  renderRow: (row: T, index: number) => ReactNode
  testid: string
  /** Gap between rows in px. */
  gap?: number
  holdReadingPoint?: boolean
  className?: string
}

export function VirtualRows<T>({
  rows,
  rowKey,
  estimate,
  renderRow,
  testid,
  gap = 4,
  holdReadingPoint = false,
  className,
}: VirtualRowsProps<T>) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const estimateAt = (index: number) => {
    const row = rows[index]
    return row === undefined ? 32 : estimate(row)
  }
  // At the top, new rows show up; once the reader scrolled away from
  // the top, rows inserted above keep the current row in place.
  const [reading, setReading] = useState(false)
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: estimateAt,
    getItemKey: index => {
      const row = rows[index]
      return row === undefined ? index : rowKey(row)
    },
    gap,
    overscan: 8,
    anchorTo: holdReadingPoint && reading ? 'end' : 'start',
    onChange: instance => setReading((instance.scrollOffset ?? 0) > 0),
    observeElementRect: observeRectWithFallback,
    measureElement: measureOr(estimateAt),
  })

  return (
    <div
      ref={scrollRef}
      data-testid={testid}
      data-total={rows.length}
      className={cn('min-h-0 flex-1 overflow-y-auto', className)}
    >
      <div
        className="relative w-full"
        style={{ height: `${virtualizer.getTotalSize()}px` }}
      >
        {virtualizer.getVirtualItems().map(item => {
          const row = rows[item.index]
          if (row === undefined) return null
          return (
            <div
              key={item.key}
              ref={virtualizer.measureElement}
              data-index={item.index}
              className="absolute top-0 left-0 w-full"
              style={{ transform: `translateY(${item.start}px)` }}
            >
              {renderRow(row, item.index)}
            </div>
          )
        })}
      </div>
    </div>
  )
}
