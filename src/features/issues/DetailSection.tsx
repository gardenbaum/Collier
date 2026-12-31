/**
 * One foldable section of the issue detail (description, dependencies,
 * comments, history, origin, state). The sections stack in one scroll
 * area so the reader reaches everything by scrolling; tabs used to
 * hide five of six bodies behind a click.
 *
 * The heading is a real `h2` holding a disclosure button
 * (`aria-expanded` / `aria-controls`, WAI-ARIA APG disclosure
 * pattern), so screen readers can jump between sections by heading.
 * The heading sticks below the pane's bar while its body
 * scrolls past, so the reader always sees where they are.
 *
 * Bodies that cost a `bd` call can be deferred with `useNearViewport`
 * until they scroll near the visible area.
 */
import { useRef, type ReactNode } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { palette, space, type } from '@/lib/design-tokens'
import { useNearViewport } from '@/hooks/use-near-viewport'
import type { DetailSection as SectionId } from '@/store/detail-sections-store'

export function DetailSection({
  id,
  title,
  count,
  open,
  onToggle,
  children,
}: {
  id: SectionId
  title: string
  /** Shown after the title when known, e.g. the number of comments. */
  count?: number
  open: boolean
  onToggle: () => void
  children: ReactNode
}) {
  const bodyId = `issue-detail-section-${id}`
  const Chevron = open ? ChevronDown : ChevronRight
  const sectionRef = useRef<HTMLElement | null>(null)
  const handleToggle = () => {
    onToggle()
    // Folding a section read from its middle would leave the view far
    // below the now short section (its heading was stuck at the top).
    // Bring the heading back to where the reader clicked it.
    if (open) {
      requestAnimationFrame(() =>
        sectionRef.current?.scrollIntoView?.({ block: 'nearest' })
      )
    }
  }
  return (
    <section
      ref={sectionRef}
      data-testid={`section-${id}`}
      aria-labelledby={`${bodyId}-heading`}
      style={sectionStyle}
    >
      <h2 id={`${bodyId}-heading`} style={headingStyle}>
        <button
          type="button"
          data-testid={`section-toggle-${id}`}
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={handleToggle}
          style={toggleStyle}
        >
          <Chevron size={14} aria-hidden="true" style={chevronStyle} />
          <span>{title}</span>
          {count !== undefined && count > 0 ? (
            <span data-testid={`section-count-${id}`} style={countStyle}>
              {count}
            </span>
          ) : null}
        </button>
      </h2>
      {open ? (
        <div id={bodyId} style={bodyStyle}>
          {children}
        </div>
      ) : null}
    </section>
  )
}

/** Renders `children` only once the slot scrolled near the view. */
export function WhenNearViewport({
  resetKey,
  placeholder,
  children,
}: {
  resetKey: string
  placeholder: ReactNode
  children: ReactNode
}) {
  const [ref, near] = useNearViewport<HTMLDivElement>(resetKey)
  return <div ref={ref}>{near ? children : placeholder}</div>
}

// The pane and the drawer both scroll under a 40 px bar (`h-10`) that
// sticks to their top; the headings stick right below it.
const STICKY_TOP = 40

const sectionStyle = {
  borderBottom: `1px solid ${palette.border}`,
  // `scrollIntoView` stops below the pane's sticky bar.
  scrollMarginTop: STICKY_TOP,
} as const

const headingStyle = {
  position: 'sticky',
  top: STICKY_TOP,
  zIndex: 1,
  margin: 0,
  backgroundColor: palette.bg,
} as const

const toggleStyle = {
  display: 'flex',
  alignItems: 'center',
  gap: space[2],
  width: '100%',
  minHeight: 36,
  paddingInline: space[4],
  paddingBlock: space[2],
  border: 0,
  backgroundColor: 'transparent',
  color: palette.textPrimary,
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.xs,
  fontWeight: type.fontWeight.semibold,
  letterSpacing: type.letterSpacing.caps,
  textTransform: 'uppercase',
  textAlign: 'left',
  cursor: 'pointer',
} as const

const chevronStyle = {
  flexShrink: 0,
  color: palette.textMuted,
} as const

const countStyle = {
  fontFamily: type.fontFamily.mono,
  fontWeight: type.fontWeight.regular,
  color: palette.textMuted,
  letterSpacing: type.letterSpacing.normal,
} as const

const bodyStyle = {
  paddingInline: space[4],
  paddingBottom: space[4],
} as const
