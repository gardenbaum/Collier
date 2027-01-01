/**
 * The last errors of this session, for an error report (wave 2027
 * B8). Kept in memory only; the logger records every `error` line.
 */
const MAX = 50
const MAX_LINE = 600
const lines: string[] = []

export function recordError(message: string, context?: unknown): void {
  let line = `${new Date().toISOString()} ${message}`
  if (context !== undefined) {
    try {
      line += ` ${JSON.stringify(context, errorFields)}`
    } catch {
      line += ' [context not serialisable]'
    }
  }
  lines.push(line.length > MAX_LINE ? `${line.slice(0, MAX_LINE)}…` : line)
  if (lines.length > MAX) lines.splice(0, lines.length - MAX)
}

/** Errors have no enumerable fields; keep message and stack. */
function errorFields(_key: string, value: unknown): unknown {
  return value instanceof Error
    ? { name: value.name, message: value.message, stack: value.stack }
    : value
}

export function recentErrors(): string[] {
  return [...lines]
}

/** @internal Test helper: forget every recorded error. */
export function clearRecentErrors(): void {
  lines.length = 0
}
