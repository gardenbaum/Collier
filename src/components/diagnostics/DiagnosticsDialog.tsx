/**
 * DiagnosticsDialog — what Collier costs right now (Collier wave
 * «Mensch und Agenten im Blick», package 5): bd calls per minute,
 * latency p50/p95 overall and per subcommand, watcher events, the
 * query cache and the issues held in memory. Refreshes every two
 * seconds while open. «Measure bd start» runs `bd --version` five
 * times: bd's bare process start cost, the basis for deciding
 * whether a long-running `bd serve` would pay off.
 *
 * Native-01 A05 adds the cost of one reconciliation (full reads,
 * hash probes, fallbacks, read/diff time, batch size), output bytes,
 * concurrent bd processes and the event-to-frame time measured here
 * in the UI. «Copy report» copies everything as JSON. Opening the
 * dialog only reads counters: it never starts a bd process.
 */
import { useState } from 'react'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { commands } from '@/lib/tauri-bindings'
import { formatBdError } from '@/lib/error-format'
import { cacheStats, WORKSPACE_CACHE_LIMIT } from '@/lib/workspace-cache'
import { useUIStore } from '@/store/ui-store'
import { visibleLatencyStats } from '@/lib/visible-latency'
import { batchStageStats } from '@/lib/batch-stages'
import { useWorkspaceStore } from '@/store/workspace-store'
import { StoreMaintenance } from './StoreMaintenance'

const REFRESH_MS = 2000

export function DiagnosticsDialog() {
  const open = useUIStore(s => s.diagnosticsOpen)
  return (
    <Dialog
      open={open}
      onOpenChange={next => useUIStore.getState().setDiagnosticsOpen(next)}
    >
      {open ? <DiagnosticsContent /> : null}
    </Dialog>
  )
}

function DiagnosticsContent() {
  const { t } = useTranslation()
  const client = useQueryClient()
  const repoPath = useWorkspaceStore(s => s.repoPath)
  const [cache, setCache] = useState(() => cacheStats(client))
  const [visible, setVisible] = useState(visibleLatencyStats)
  const [stages, setStages] = useState(batchStageStats)
  const stats = useQuery({
    queryKey: ['diagnostics', 'bd'],
    queryFn: async () => {
      setCache(cacheStats(client))
      setVisible(visibleLatencyStats())
      setStages(batchStageStats())
      return commands.bdDiagnostics()
    },
    refetchInterval: REFRESH_MS,
    staleTime: 0,
    gcTime: 0,
  })
  const startup = useMutation({
    mutationFn: async () => {
      const result = await commands.bdMeasureStartup(5)
      if (result.status === 'ok') return result.data
      throw result.error
    },
  })
  const data = stats.data
  const reconcile = data?.reconcile
  const copyReport = async () => {
    const report = { bd: data ?? null, visible, cache }
    try {
      await writeText(JSON.stringify(report, null, 2))
      toast.success(t('diagnostics.reportCopied'))
    } catch {
      toast.error(t('diagnostics.reportCopyFailed'))
    }
  }

  return (
    <DialogContent data-testid="diagnostics-dialog" className="sm:max-w-xl">
      <DialogHeader>
        <DialogTitle>{t('diagnostics.title')}</DialogTitle>
        <DialogDescription>{t('diagnostics.description')}</DialogDescription>
      </DialogHeader>

      {/* First: the store hint above the list leads here. */}
      {repoPath ? <StoreMaintenance key={repoPath} cwd={repoPath} /> : null}

      <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-[13px]">
        <Metric
          id="calls-minute"
          label={t('diagnostics.callsPerMinute')}
          value={data?.callsLastMinute}
        />
        <Metric
          id="errors-minute"
          label={t('diagnostics.errorsPerMinute')}
          value={data?.errorsLastMinute}
        />
        <Metric
          id="latency"
          label={t('diagnostics.latency')}
          value={
            data
              ? t('diagnostics.latencyValue', {
                  p50: data.p50Ms,
                  p95: data.p95Ms,
                  max: data.maxMs,
                })
              : undefined
          }
        />
        <Metric
          id="calls-total"
          label={t('diagnostics.callsTotal')}
          value={data?.callsTotal}
        />
        <Metric
          id="shared-reads"
          label={t('diagnostics.sharedReads')}
          value={data?.sharedReads}
        />
        <Metric
          id="issues"
          label={t('diagnostics.issuesInMemory')}
          value={cache.issuesInMemory}
        />
        <Metric
          id="writes-pending"
          label={t('diagnostics.writesPending')}
          value={cache.writesPending}
        />
        <Metric
          id="queries"
          label={t('diagnostics.queries')}
          value={cache.queries}
        />
        <Metric
          id="workspaces"
          label={t('diagnostics.workspaces')}
          value={t('diagnostics.workspacesValue', {
            count: cache.workspaces,
            limit: WORKSPACE_CACHE_LIMIT,
          })}
        />
        <Metric
          id="watcher"
          label={t('diagnostics.watcherEvents')}
          value={data?.watcherEvents.reduce((sum, e) => sum + e.count, 0)}
        />
        <Metric
          id="processes"
          label={t('diagnostics.processes')}
          value={
            data
              ? t('diagnostics.processesValue', {
                  now: data.inFlight,
                  peak: data.peakInFlight,
                })
              : undefined
          }
        />
        <Metric
          id="bytes"
          label={t('diagnostics.bytes')}
          value={data ? formatBytes(data.bytesWindow ?? 0) : undefined}
        />
        <Metric
          id="reconciles"
          label={t('diagnostics.reconciles')}
          value={
            reconcile
              ? t('diagnostics.reconcilesValue', {
                  reads: reconcile.fullReads,
                  quick: reconcile.quickReads,
                  targeted: reconcile.targetedReads,
                  probes: reconcile.hashProbes,
                  fallbacks: reconcile.probeFallbacks,
                  failed: reconcile.failed,
                })
              : undefined
          }
        />
        <Metric
          id="reconcile-time"
          label={t('diagnostics.reconcileTime')}
          value={
            reconcile
              ? t('diagnostics.reconcileTimeValue', {
                  read50: reconcile.readP50Ms,
                  read95: reconcile.readP95Ms,
                  diff50: reconcile.diffP50Ms,
                  diff95: reconcile.diffP95Ms,
                })
              : undefined
          }
        />
        <Metric
          id="batch"
          label={t('diagnostics.batch')}
          value={
            reconcile
              ? t('diagnostics.batchValue', {
                  p95: reconcile.batchP95,
                  max: reconcile.batchMax,
                })
              : undefined
          }
        />
        <Metric
          id="visible"
          label={t('diagnostics.visible')}
          value={t('diagnostics.visibleValue', {
            p50: visible.p50Ms,
            p95: visible.p95Ms,
            count: visible.count,
          })}
        />
        <Metric
          id="stages"
          label={t('diagnostics.stages')}
          value={t('diagnostics.stagesValue', {
            ...stages.p50Ms,
            p95: stages.p95Ms.total,
            count: stages.count,
          })}
        />
      </dl>

      {data && data.commands.length > 0 ? (
        <table
          data-testid="diagnostics-commands"
          className="w-full text-left text-[12px]"
        >
          <thead className="text-[color:var(--muted-foreground)]">
            <tr>
              <th className="font-medium">{t('diagnostics.command')}</th>
              <th className="font-medium">{t('diagnostics.count')}</th>
              <th className="font-medium">p50</th>
              <th className="font-medium">p95</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {data.commands.slice(0, 8).map(c => (
              <tr key={c.command}>
                <td className="font-mono">{c.command}</td>
                <td>{c.count}</td>
                <td>{c.p50Ms} ms</td>
                <td>{c.p95Ms} ms</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}

      <div className="flex flex-col gap-1 text-[12px]">
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            data-testid="diagnostics-measure"
            disabled={startup.isPending}
            onClick={() => startup.mutate()}
          >
            {t('diagnostics.measureStartup')}
          </Button>
          <Button
            size="sm"
            variant="outline"
            data-testid="diagnostics-copy-report"
            onClick={() => void copyReport()}
          >
            {t('diagnostics.copyReport')}
          </Button>
          {startup.data ? (
            <span data-testid="diagnostics-startup">
              {t('diagnostics.startupResult', {
                median: startup.data.medianMs,
                runs: startup.data.runsMs.join(' / '),
              })}
            </span>
          ) : null}
          {startup.isError ? (
            <span role="alert" className="text-[color:var(--danger)]">
              {formatBdError(startup.error)}
            </span>
          ) : null}
        </div>
        <p className="text-[color:var(--muted-foreground)]">
          {t('diagnostics.startupHint')}
        </p>
      </div>
    </DialogContent>
  )
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function Metric({
  id,
  label,
  value,
}: {
  id: string
  label: string
  value: string | number | undefined
}) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <dt className="text-[color:var(--muted-foreground)]">{label}</dt>
      <dd data-testid={`diagnostics-${id}`} className="tabular-nums">
        {value ?? '–'}
      </dd>
    </div>
  )
}
