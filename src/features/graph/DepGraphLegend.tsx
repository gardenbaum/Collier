/**
 * Legend in the corner of the dependency graph: what each line and
 * card style means and which way the arrows point. The samples use
 * the same styles as the graph (`edgeStrokeStyle`), so the two never
 * drift. It folds to a small button; the choice is kept in the graph
 * options (`collier-graph-prefs`).
 */
import type { CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import { Info, X } from 'lucide-react'
import { palette, radius, space, type } from '@/lib/design-tokens'
import { useGraphPrefsStore } from '@/store/graph-prefs-store'
import { edgeStrokeStyle, type EdgeKind } from './depGraphLayout'

function LineSample({
  kind,
  critical,
}: {
  kind: EdgeKind
  critical?: boolean
}) {
  const style = edgeStrokeStyle(kind)
  const stroke = critical ? palette.accent : style.stroke
  const width = critical ? 3 : style.strokeWidth
  return (
    <svg width={34} height={10} aria-hidden="true" style={{ flexShrink: 0 }}>
      <path
        d="M 1 5 L 31 5 M 31 5 L 25 1 M 31 5 L 25 9"
        fill="none"
        stroke={stroke}
        strokeWidth={width}
        strokeDasharray={style.strokeDasharray}
      />
    </svg>
  )
}

function CardSample({ blocked }: { blocked?: boolean }) {
  return (
    <svg width={34} height={14} aria-hidden="true" style={{ flexShrink: 0 }}>
      <rect
        x={1}
        y={1}
        width={32}
        height={12}
        rx={2}
        fill={blocked ? palette.warningMuted : palette.surfaceHigh}
        stroke={blocked ? palette.statusBlocked : palette.textMuted}
        strokeWidth={blocked ? 2 : 1.5}
        opacity={blocked ? 1 : 0.55}
      />
    </svg>
  )
}

export function DepGraphLegend({ showCritical }: { showCritical: boolean }) {
  const { t } = useTranslation()
  const open = useGraphPrefsStore(s => s.showLegend)
  const toggle = () =>
    useGraphPrefsStore
      .getState()
      .setShowLegend(!useGraphPrefsStore.getState().showLegend)

  if (!open) {
    return (
      <button
        type="button"
        data-testid="graph-legend-open"
        onClick={toggle}
        style={{ ...boxStyle, ...buttonStyle }}
      >
        <Info size={12} aria-hidden="true" />
        {t('beads.views.graph.legend.title')}
      </button>
    )
  }

  const item = (sample: React.ReactNode, label: string, testid: string) => (
    <li style={itemStyle} data-testid={testid}>
      {sample}
      <span>{label}</span>
    </li>
  )

  return (
    <section
      data-testid="graph-legend"
      aria-label={t('beads.views.graph.legend.title')}
      style={boxStyle}
    >
      <div style={headStyle}>
        <span style={titleStyle}>{t('beads.views.graph.legend.title')}</span>
        <button
          type="button"
          data-testid="graph-legend-close"
          aria-label={t('beads.views.graph.legend.hide')}
          onClick={toggle}
          style={closeStyle}
        >
          <X size={12} aria-hidden="true" />
        </button>
      </div>
      <ul style={listStyle}>
        {item(
          <LineSample kind="blocker" />,
          t('beads.views.graph.legend.blocks'),
          'graph-legend-blocks'
        )}
        {item(
          <LineSample kind="parent" />,
          t('beads.views.graph.legend.parent'),
          'graph-legend-parent'
        )}
        {item(
          <LineSample kind="related" />,
          t('beads.views.graph.legend.related'),
          'graph-legend-related'
        )}
        {showCritical
          ? item(
              <LineSample kind="blocker" critical />,
              t('beads.views.graph.legend.critical'),
              'graph-legend-critical'
            )
          : null}
        {item(
          <CardSample blocked />,
          t('beads.views.graph.legend.blocked'),
          'graph-legend-blocked'
        )}
        {item(
          <CardSample />,
          t('beads.views.graph.legend.closed'),
          'graph-legend-closed'
        )}
      </ul>
    </section>
  )
}

const boxStyle: CSSProperties = {
  position: 'absolute',
  left: space[3],
  bottom: space[3],
  backgroundColor: palette.surface,
  border: `1px solid ${palette.borderStrong}`,
  borderRadius: radius.md,
  padding: `${space[2]}px ${space[3]}px`,
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.sm,
  color: palette.textSecondary,
  boxShadow: '0 1px 3px rgb(0 0 0 / 0.08)',
}

const buttonStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: space[1],
  cursor: 'pointer',
}

const headStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: space[3],
  marginBottom: space[1],
}

const titleStyle: CSSProperties = {
  fontWeight: type.fontWeight.semibold,
  color: palette.textPrimary,
}

const closeStyle: CSSProperties = {
  display: 'inline-flex',
  padding: 2,
  borderRadius: radius.sm,
  color: palette.textMuted,
  cursor: 'pointer',
}

const listStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  margin: 0,
  padding: 0,
  listStyle: 'none',
}

const itemStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: space[2],
}
