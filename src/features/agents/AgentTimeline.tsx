/**
 * AgentTimeline — who did what, when (wave 2027 C8): one lane per
 * actor with a point per claim, close, comment, change, heartbeat and
 * recorded tool call in the chosen window. Rules and sources:
 * `src/lib/agent-timeline.ts`. Each point opens its issue; the journal
 * and the audit log add detail when they are on.
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChartGantt } from 'lucide-react'
import { SegmentedButton } from '@/components/beads/SegmentedButton'
import {
  buildTimeline,
  position,
  TIMELINE_WINDOWS,
  type TimelineKind,
  type TimelinePoint,
  type TimelineWindow,
} from '@/lib/agent-timeline'
import type { IssueRow } from '@/lib/bindings'
import { useAuditLog } from '@/hooks/useAuditLog'
import { useJournal } from '@/hooks/useJournal'
import { useNow } from '@/hooks/useAgentInsights'
import { cn } from '@/lib/utils'

const KIND_CLASS: Record<TimelineKind, string> = {
  claim: 'bg-[color:var(--accent)]',
  close: 'bg-[color:var(--success)]',
  comment: 'bg-[color:var(--warning)]',
  change: 'bg-[color:var(--muted-foreground)]',
  heartbeat: 'border border-[color:var(--accent)] bg-transparent',
  tool: 'border border-[color:var(--muted-foreground)] bg-transparent',
  // A diamond as well as red: tells a failure from a comment without colour.
  failure: 'rotate-45 rounded-none bg-[color:var(--danger)]',
}

const KINDS = Object.keys(KIND_CLASS) as TimelineKind[]

export interface AgentTimelineProps {
  cwd: string
  rows: readonly IssueRow[]
  /** Fixed time for tests; the card keeps its own clock otherwise. */
  now?: number
  onOpenIssue: (id: string) => void
}

function formatTime(at: number, language: string, windowMs: number): string {
  const date = new Date(at)
  return windowMs > TIMELINE_WINDOWS['24h']
    ? date.toLocaleString(language, {
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
      })
    : date.toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' })
}

export function AgentTimeline({
  cwd,
  rows,
  now: fixedNow,
  onOpenIssue,
}: AgentTimelineProps) {
  const { t, i18n } = useTranslation()
  const clock = useNow(30_000)
  const now = fixedNow ?? clock
  const [range, setRange] = useState<TimelineWindow>('8h')
  const journal = useJournal(cwd)
  const audit = useAuditLog(cwd)
  const windowMs = TIMELINE_WINDOWS[range]
  const lanes = buildTimeline({
    rows,
    journal: journal.data?.entries ?? [],
    audit: audit.data?.entries ?? [],
    now,
    windowMs,
  })
  const detailed =
    journal.data?.enabled === true || audit.data?.enabled === true

  const label = (point: TimelinePoint) =>
    [
      t(`beads.views.agents.timeline.kind.${point.kind}`),
      point.issueId,
      point.detail,
      formatTime(point.at, i18n.language, windowMs),
    ]
      .filter(Boolean)
      .join(' · ')

  return (
    <section
      data-testid="agent-timeline"
      aria-labelledby="agent-timeline-title"
      className="flex flex-col gap-3 rounded-[var(--radius)] border border-[color:var(--border)] p-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <ChartGantt className="size-4 shrink-0" aria-hidden />
        <h3 id="agent-timeline-title" className="text-[13px] font-semibold">
          {t('beads.views.agents.timeline.title')}
        </h3>
        <div
          role="group"
          aria-label={t('beads.views.agents.timeline.range')}
          className="ml-auto flex items-center gap-1"
        >
          {(Object.keys(TIMELINE_WINDOWS) as TimelineWindow[]).map(key => (
            <SegmentedButton
              key={key}
              testid={`agent-timeline-range-${key}`}
              pressed={range === key}
              onClick={() => setRange(key)}
            >
              {t(`beads.views.agents.timeline.window.${key}`)}
            </SegmentedButton>
          ))}
        </div>
      </div>

      {lanes.length === 0 ? (
        <p
          data-testid="agent-timeline-empty"
          className="text-[12px] text-[color:var(--muted-foreground)]"
        >
          {t('beads.views.agents.timeline.empty')}
        </p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {lanes.map(lane => (
            <li
              key={lane.actor}
              data-testid={`agent-timeline-lane-${lane.actor}`}
              className="flex items-center gap-2"
            >
              <span
                className="w-28 shrink-0 truncate text-[12px]"
                title={lane.actor}
              >
                {lane.actor}
              </span>
              <div className="relative h-4 min-w-0 flex-1 rounded-sm bg-[color:var(--sidebar-accent)]">
                {lane.points.map(point => (
                  <button
                    key={`${point.kind}-${point.issueId ?? ''}-${point.at}`}
                    type="button"
                    data-testid="agent-timeline-point"
                    data-kind={point.kind}
                    data-issue={point.issueId ?? undefined}
                    aria-label={label(point)}
                    title={label(point)}
                    disabled={point.issueId === null}
                    onClick={() => point.issueId && onOpenIssue(point.issueId)}
                    style={{
                      left: `${position(point.at, now, windowMs)}%`,
                    }}
                    className={cn(
                      'absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[color:var(--ring)]',
                      KIND_CLASS[point.kind]
                    )}
                  />
                ))}
              </div>
              {lane.hidden > 0 ? (
                <span className="shrink-0 text-[11px] text-[color:var(--muted-foreground)]">
                  {t('beads.views.agents.timeline.hidden', {
                    count: lane.hidden,
                  })}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[color:var(--muted-foreground)]">
        <span className="w-28 shrink-0">
          {formatTime(now - windowMs, i18n.language, windowMs)}
        </span>
        {KINDS.map(kind => (
          <span key={kind} className="flex items-center gap-1">
            <span
              aria-hidden
              className={cn(
                'inline-block size-2 rounded-full',
                KIND_CLASS[kind]
              )}
            />
            {t(`beads.views.agents.timeline.kind.${kind}`)}
          </span>
        ))}
        <span className="ml-auto">{t('beads.views.agents.timeline.now')}</span>
      </div>
      {detailed ? null : (
        <p
          data-testid="agent-timeline-hint"
          className="text-[11px] text-[color:var(--muted-foreground)]"
        >
          {t('beads.views.agents.timeline.hint')}
        </p>
      )}
    </section>
  )
}
