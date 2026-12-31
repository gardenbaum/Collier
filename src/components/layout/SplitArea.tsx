/**
 * SplitArea — the view area, as one view or as two halves side by
 * side (Tempo-01 package 7b, Collier-3jg.7).
 *
 * The active half renders from the live stores; the other half from
 * its saved state (`HalfContext`). A press anywhere in the other half
 * makes it active before the click lands, so a click there always
 * acts on that half. The active half carries a frame and
 * `data-half-active`, which the keyboard hook uses to walk only its
 * rows. Both halves keep the same element tree whichever is active,
 * so a swap re-renders them in place.
 */
import { useDefaultLayout } from 'react-resizable-panels'
import { useTranslation } from 'react-i18next'
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from '@/components/ui/resizable'
import { ViewsRouter } from '@/components/beads/ViewsRouter'
import { HalfContext } from '@/lib/split-half'
import { cn } from '@/lib/utils'
import {
  splitOf,
  useSplitViewStore,
  type Half,
  type HalfState,
} from '@/store/split-view-store'

export interface SplitAreaProps {
  cwd: string
  onOpenIssue: (id: string) => void
}

const NO_STATE = { state: null }

function HalfFrame({
  cwd,
  half,
  state,
  framed,
  onOpenIssue,
}: SplitAreaProps & {
  half: Half
  /** The saved state while this half is not the active one. */
  state: HalfState | null
  framed: boolean
}) {
  const { t } = useTranslation()
  const active = state === null
  return (
    <div
      data-testid={`split-half-${half}`}
      data-half-active={active ? 'true' : 'false'}
      aria-label={framed ? t(`splitView.${half}`) : undefined}
      role={framed ? 'group' : undefined}
      onPointerDownCapture={() => {
        if (!active) useSplitViewStore.getState().activate(cwd, half)
      }}
      onFocusCapture={() => {
        if (!active) useSplitViewStore.getState().activate(cwd, half)
      }}
      className={cn(
        'flex h-full min-w-0 flex-col overflow-hidden',
        framed && 'border-2',
        framed && active && 'border-[color:var(--accent)]',
        framed && !active && 'border-transparent'
      )}
    >
      <HalfContext value={active ? NO_STATE : { state }}>
        <ViewsRouter cwd={cwd} onOpenIssue={onOpenIssue} />
      </HalfContext>
    </div>
  )
}

export function SplitArea({ cwd, onOpenIssue }: SplitAreaProps) {
  const { t } = useTranslation()
  const split = useSplitViewStore(s => splitOf(s, cwd))
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id: 'collier-split-view',
    panelIds: ['left', 'right'],
    onlySaveAfterUserInteractions: true,
  })
  if (split === null) {
    return (
      <HalfFrame
        cwd={cwd}
        half="left"
        state={null}
        framed={false}
        onOpenIssue={onOpenIssue}
      />
    )
  }
  const stateOf = (half: Half) => (split.active === half ? null : split.other)
  return (
    <ResizablePanelGroup
      direction="horizontal"
      className="min-h-0 flex-1"
      defaultLayout={defaultLayout}
      onLayoutChanged={onLayoutChanged}
      data-testid="split-view"
    >
      <ResizablePanel id="left" minSize="280px">
        <HalfFrame
          cwd={cwd}
          half="left"
          state={stateOf('left')}
          framed
          onOpenIssue={onOpenIssue}
        />
      </ResizablePanel>
      <ResizableHandle
        aria-label={t('splitView.resize')}
        data-testid="split-view-resize"
      />
      <ResizablePanel id="right" minSize="280px">
        <HalfFrame
          cwd={cwd}
          half="right"
          state={stateOf('right')}
          framed
          onOpenIssue={onOpenIssue}
        />
      </ResizablePanel>
    </ResizablePanelGroup>
  )
}
