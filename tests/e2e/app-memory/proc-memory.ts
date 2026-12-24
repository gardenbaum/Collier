/**
 * Resident memory of the running Collier app and its WebKit helper
 * processes, read from Linux /proc (Collier-8jw). The app is found by
 * its process name; WebKitWebProcess and WebKitNetworkProcess are
 * counted when they descend from it, so a second WebKit app on the
 * runner does not leak into the numbers.
 */
import { readdirSync, readFileSync } from 'node:fs'

export interface ProcessInfo {
  pid: number
  ppid: number
  /** `comm`: the first 15 characters of the executable name. */
  name: string
  rssKb: number
}

export interface MemorySample {
  /** Seconds since the run started. */
  t: number
  /** The collier process itself. */
  appKb: number
  /** All WebKit processes under it (web content, network, GPU). */
  webkitKb: number
  totalKb: number
  processes: number
}

/** `VmRSS` in kB from /proc/<pid>/status text, 0 when missing. */
export function rssFromStatus(status: string): number {
  const match = /^VmRSS:\s+(\d+)\s+kB/m.exec(status)
  return match ? Number(match[1]) : 0
}

/** The parent pid from /proc/<pid>/stat text; the name may hold spaces. */
export function ppidFromStat(stat: string): number {
  const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
  return Number(rest[1] ?? 0)
}

export function readProcesses(): ProcessInfo[] {
  const out: ProcessInfo[] = []
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue
    try {
      const name = readFileSync(`/proc/${entry}/comm`, 'utf8').trim()
      const ppid = ppidFromStat(readFileSync(`/proc/${entry}/stat`, 'utf8'))
      const rssKb = rssFromStatus(readFileSync(`/proc/${entry}/status`, 'utf8'))
      out.push({ pid: Number(entry), ppid, name, rssKb })
    } catch {
      // The process ended between readdir and read.
    }
  }
  return out
}

/** Sums the app and its WebKit descendants; null without an app. */
export function measure(
  processes: readonly ProcessInfo[],
  t: number
): MemorySample | null {
  const app = processes.find(p => p.name === 'collier')
  if (!app) return null
  const children = new Map<number, ProcessInfo[]>()
  for (const p of processes) {
    const list = children.get(p.ppid) ?? []
    list.push(p)
    children.set(p.ppid, list)
  }
  let webkitKb = 0
  let count = 1
  const stack = [...(children.get(app.pid) ?? [])]
  while (stack.length > 0) {
    const p = stack.pop() as ProcessInfo
    if (p.name.startsWith('WebKit')) {
      webkitKb += p.rssKb
      count += 1
    }
    stack.push(...(children.get(p.pid) ?? []))
  }
  return {
    t,
    appKb: app.rssKb,
    webkitKb,
    totalKb: app.rssKb + webkitKb,
    processes: count,
  }
}

export interface MemorySummary {
  first: number
  max: number
  last: number
  /**
   * Growth from the median of the first quarter to the median of the
   * last quarter, in percent: robust against one GC spike.
   */
  growthPct: number
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0
    ? ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2
    : (sorted[mid] ?? 0)
}

export function summarize(values: readonly number[]): MemorySummary | null {
  if (values.length === 0) return null
  const quarter = Math.max(1, Math.floor(values.length / 4))
  const start = median(values.slice(0, quarter))
  const end = median(values.slice(-quarter))
  return {
    first: values[0] ?? 0,
    max: Math.max(...values),
    last: values[values.length - 1] ?? 0,
    growthPct:
      start === 0 ? 0 : Math.round(((end - start) / start) * 1000) / 10,
  }
}
