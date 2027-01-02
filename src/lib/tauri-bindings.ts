/**
 * Re-export generated Tauri bindings with project conventions
 *
 * This file provides type-safe access to all Tauri commands.
 * Types are auto-generated from Rust by tauri-specta.
 *
 * @example
 * ```typescript
 * import { commands } from '@/lib/tauri-bindings'
 *
 * const result = await commands.savePreferences(prefs)
 * if (result.status === 'error') {
 *   toast.error(formatError(result.error))
 * }
 * ```
 *
 * @see docs/developer/tauri-commands.md for full documentation
 */

export { commands } from './bindings'
export type {
  AppPreferences,
  BdDiagnosis,
  BdError,
  BdProblem,
  IssueRow,
  RuleSettings,
  Value,
} from './bindings'

import type { Issue } from './bindings'

/** Issue priority as it crosses the IPC bridge: 0 (highest) to 4. */
export type IssuePriority = Issue['priority']

/**
 * Resolved value of every fallible command. tauri-specta inlines this
 * shape into each command's signature instead of exporting a named type.
 */
export type Result<T, E> =
  { status: 'ok'; data: T } | { status: 'error'; error: E }
