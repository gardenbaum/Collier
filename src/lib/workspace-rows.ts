/**
 * The issue rows of each open workspace (wave Native-02, epic E).
 *
 * Rust sends one ordered stream of watcher batches per workspace. It
 * already holds the optimistic row of an edit, bd's answer and the
 * rollback of a refused write, so the frontend keeps exactly what the
 * batches say and nothing else writes rows.
 *
 * A plain module with `useSyncExternalStore`, not Zustand: a delta
 * changes the map it names in place and the row array is built once
 * per change on first read, which an immutable store would copy on
 * every batch.
 *
 * Writers: `applyBatchToRows` (the watcher sync), `seedRows` (the
 * first load, through `watcher-sync`) and `dropWorkspaceRows`
 * (`workspace-cache`, when a workspace is no longer open). A test
 * (`workspace-rows.writers.test.ts`) fails when any other file under
 * `src/` names them.
 */
import { useSyncExternalStore } from 'react'
import type { WatcherBatch } from '@/lib/bindings'
import type { IssueRow } from '@/lib/tauri-bindings'
import { sameIssueRow } from '@/lib/issue-row'

/** What a view reads. The object and `rows` stay the same until the
 *  next change, so they can be used as memo dependencies. */
export interface WorkspaceRowsSnapshot {
  /** Every row in bd's order. Empty until `loaded`. */
  rows: IssueRow[]
  /** A baseline or a seed arrived. */
  loaded: boolean
  /** Ids with a write in flight: their rows show what the user
   *  typed, not yet what bd confirmed. */
  pending: ReadonlySet<string>
  /** The rows come from the start cache (Tempo-01 package 4) and no
   *  read has confirmed them yet: when they were saved (ISO time).
   *  `null` once a real read or batch filled the workspace. */
  cachedAt: string | null
}

interface Entry {
  byId: Map<string, IssueRow>
  /** Ids in bd's order. */
  ids: string[]
  pending: ReadonlySet<string>
  loaded: boolean
  cachedAt: string | null
  /** Watcher batches applied; 0 while only a seed filled it. */
  batches: number
  /** Built on first read after a change. */
  snapshot: WorkspaceRowsSnapshot | null
}

const NO_IDS: ReadonlySet<string> = new Set()
const EMPTY: WorkspaceRowsSnapshot = {
  rows: [],
  loaded: false,
  pending: NO_IDS,
  cachedAt: null,
}

const entries = new Map<string, Entry>()
const listeners = new Map<string, Set<() => void>>()

/** Query key of the loader behind `useBeadList`. Its data is only a
 *  marker; the rows live here. */
export const rowsLoaderKey = (cwd: string | null) => ['beads', 'rows', cwd]

function entryOf(cwd: string): Entry {
  let entry = entries.get(cwd)
  if (entry === undefined) {
    entry = {
      byId: new Map(),
      ids: [],
      pending: NO_IDS,
      loaded: false,
      cachedAt: null,
      batches: 0,
      snapshot: null,
    }
    entries.set(cwd, entry)
  }
  return entry
}

function changed(cwd: string, entry: Entry): void {
  entry.snapshot = null
  for (const listener of listeners.get(cwd) ?? []) listener()
}

/**
 * Replace every row with `rows`, keeping the object of each row that
 * didn't change (`sameIssueRow`). Returns whether anything differs.
 */
function replaceAll(entry: Entry, rows: readonly IssueRow[]): boolean {
  const byId = new Map<string, IssueRow>()
  let differs = !entry.loaded || rows.length !== entry.ids.length
  const ids = rows.map((row, index) => {
    const old = entry.byId.get(row.id)
    const same = old !== undefined && sameIssueRow(old, row)
    byId.set(row.id, same ? old : row)
    differs ||= !same || entry.ids[index] !== row.id
    return row.id
  })
  if (!differs) return false
  entry.byId = byId
  entry.ids = ids
  entry.loaded = true
  return true
}

/** `ids` in the order of `order`; ids it doesn't name come last. */
function inOrder(ids: readonly string[], order: readonly string[]): string[] {
  const left = new Set(ids)
  const next: string[] = []
  for (const id of order) {
    if (left.delete(id)) next.push(id)
  }
  for (const id of ids) {
    if (left.has(id)) next.push(id)
  }
  return next
}

/** Apply a delta; returns whether a row or the order changed. */
function applyDelta(entry: Entry, batch: WatcherBatch): boolean {
  let differs = false
  let ids = entry.ids
  const gone = new Set<string>()
  for (const id of batch.deleted) {
    if (entry.byId.delete(id)) gone.add(id)
  }
  if (gone.size > 0) {
    differs = true
    ids = ids.filter(id => !gone.has(id))
  }
  const deleted = new Set(batch.deleted)
  let appended = false
  for (const row of batch.upserts) {
    if (deleted.has(row.id)) continue
    const old = entry.byId.get(row.id)
    if (old !== undefined && sameIssueRow(old, row)) continue
    differs = true
    entry.byId.set(row.id, row)
    if (old !== undefined) continue
    if (!appended) {
      appended = true
      if (ids === entry.ids) ids = [...ids]
    }
    ids.push(row.id)
  }
  if (batch.order != null) {
    const ordered = inOrder(ids, batch.order)
    if (ordered.some((id, index) => id !== entry.ids[index])) differs = true
    ids = ordered
  }
  if (ids !== entry.ids && differs) entry.ids = ids
  return differs
}

function sameIds(a: ReadonlySet<string>, b: readonly string[]): boolean {
  return a.size === b.length && b.every(id => a.has(id))
}

/**
 * Write a watcher batch. Returns the ids a delta names (upserted and
 * deleted), for the views that depend on them.
 *
 * Only a baseline can fill a workspace without rows. Any other batch
 * throws there: the rows it builds on are missing, and the caller
 * asks the watcher for a baseline.
 */
export function applyBatchToRows(batch: WatcherBatch): Set<string> {
  const cwd = batch.repoPath
  const named = new Set<string>()
  if (batch.kind !== 'baseline' && entries.get(cwd)?.loaded !== true) {
    throw new Error(`workspace-rows: ${batch.kind} batch without a baseline`)
  }
  const entry = entryOf(cwd)
  // Rows from the start cache are confirmed or replaced by any batch.
  let differs = entry.cachedAt !== null
  entry.cachedAt = null
  if (batch.kind === 'baseline') {
    differs = replaceAll(entry, batch.upserts) || differs
  } else if (batch.kind === 'delta') {
    for (const row of batch.upserts) named.add(row.id)
    for (const id of batch.deleted) named.add(id)
    differs = applyDelta(entry, batch) || differs
  }
  if (!sameIds(entry.pending, batch.pending)) {
    entry.pending = new Set(batch.pending)
    differs = true
  }
  entry.batches += 1
  if (differs) changed(cwd, entry)
  return named
}

/**
 * How many watcher batches `cwd` has taken. A load reads it before
 * it starts and passes it to `seedRows`.
 */
export function rowsMark(cwd: string): number {
  return entries.get(cwd)?.batches ?? 0
}

/**
 * Fill `cwd` with the rows of a load that started at `mark`. A batch
 * that arrived since then is newer: the seed is dropped and false is
 * returned.
 *
 * With `cachedAt` the rows come from the start cache: they only fill
 * a workspace that has no rows yet, and stay marked as unconfirmed
 * until a real seed or batch replaces them.
 */
export function seedRows(
  cwd: string,
  rows: readonly IssueRow[],
  mark: number,
  cachedAt: string | null = null
): boolean {
  if (rowsMark(cwd) !== mark) return false
  if (cachedAt !== null && entries.get(cwd)?.loaded === true) return false
  const entry = entryOf(cwd)
  let differs = replaceAll(entry, rows)
  if (entry.cachedAt !== cachedAt) {
    entry.cachedAt = cachedAt
    differs = true
  }
  if (differs) changed(cwd, entry)
  return true
}

/**
 * Forget the rows of `cwd`, unless a mounted view reads them.
 * Returns whether they are gone.
 */
export function dropWorkspaceRows(cwd: string): boolean {
  if ((listeners.get(cwd)?.size ?? 0) > 0) return false
  entries.delete(cwd)
  return true
}

function snapshotOf(cwd: string | null): WorkspaceRowsSnapshot {
  const entry = cwd === null ? undefined : entries.get(cwd)
  if (entry === undefined) return EMPTY
  entry.snapshot ??= {
    rows: entry.ids.map(id => entry.byId.get(id) as IssueRow),
    loaded: entry.loaded,
    pending: entry.pending,
    cachedAt: entry.cachedAt,
  }
  return entry.snapshot
}

function subscribe(cwd: string | null, listener: () => void): () => void {
  if (cwd === null) return () => undefined
  const set = listeners.get(cwd) ?? new Set()
  listeners.set(cwd, set)
  set.add(listener)
  return () => {
    set.delete(listener)
    if (set.size === 0 && listeners.get(cwd) === set) listeners.delete(cwd)
  }
}

/** The rows of `cwd` for a component; re-renders on every change. */
export function useWorkspaceRows(cwd: string | null): WorkspaceRowsSnapshot {
  return useSyncExternalStore(
    listener => subscribe(cwd, listener),
    () => snapshotOf(cwd)
  )
}

/**
 * Ids of `cwd` with a write in flight (Work-01 E). Re-renders only
 * when that set changes, not on every row change.
 */
export function useWorkspacePending(cwd: string | null): ReadonlySet<string> {
  return useSyncExternalStore(
    listener => subscribe(cwd, listener),
    () => (cwd === null ? NO_IDS : (entries.get(cwd)?.pending ?? NO_IDS))
  )
}

/**
 * One row of `cwd` for a component (an issue tab's title). Re-renders
 * only when that row changes: a delta replaces the rows it names.
 */
export function useWorkspaceRow(
  cwd: string | null,
  id: string
): IssueRow | undefined {
  return useSyncExternalStore(
    listener => subscribe(cwd, listener),
    () => (cwd === null ? undefined : entries.get(cwd)?.byId.get(id))
  )
}

/** The rows of `cwd` for a callback; `undefined` until loaded. */
export function getWorkspaceRows(cwd: string): IssueRow[] | undefined {
  const snapshot = snapshotOf(cwd)
  return snapshot.loaded ? snapshot.rows : undefined
}

/** One row of `cwd`, without building the list. */
export function getWorkspaceRow(cwd: string, id: string): IssueRow | undefined {
  return entries.get(cwd)?.byId.get(id)
}

/** Whether `cwd` has rows (a baseline or a seed arrived). */
export function hasWorkspaceRows(cwd: string): boolean {
  return entries.get(cwd)?.loaded === true
}

export interface WorkspaceRowsStats {
  /** Workspaces with rows kept. */
  workspaces: string[]
  /** Rows kept over all workspaces. */
  rows: number
  /** Ids with a write in flight over all workspaces. */
  pending: number
}

/** Counts for the diagnostics window and the workspace limit. */
export function workspaceRowsStats(): WorkspaceRowsStats {
  let rows = 0
  let pending = 0
  for (const entry of entries.values()) {
    rows += entry.byId.size
    pending += entry.pending.size
  }
  return { workspaces: [...entries.keys()], rows, pending }
}

/** @internal Test helper: forget every workspace. */
export function resetWorkspaceRowsForTests(): void {
  entries.clear()
  for (const set of listeners.values()) {
    for (const listener of set) listener()
  }
}
