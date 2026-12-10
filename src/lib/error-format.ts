import i18n from '@/i18n/config'
import type { BdError } from '@/lib/tauri-bindings'

/**
 * Wrap an interpolated value (CLI output, path, id) in a first-strong
 * isolate (U+2068 … U+2069) when the UI is RTL, so Latin text keeps its
 * own order and punctuation inside an Arabic sentence. LTR languages
 * get the value unchanged.
 */
function isolate(value: string): string {
  return i18n.dir() === 'rtl' ? `\u2068${value}\u2069` : value
}

/**
 * Extract a human-readable message from a Tauri / bd error union.
 *
 * ponytail: BdError is a tagged union with 10 variants. We collapse it
 * to a single string for rendering:
 *   - NonZeroExit surfaces stderr as `bd failed: <stderr>` so the
 *     user sees the real failure reason from the CLI.
 *   - Any other variant with a `message` returns that.
 *   - Otherwise known variants get their translated `formatBdError`
 *     sentence; unknown ones fall back to the `type` discriminator so
 *     even half-formed errors give the user a clue.
 *
 * Non-Tauri cases:
 *   - `Error` instances surface `err.message`.
 *   - Anything else falls through to `fallback` when supplied,
 *     else `String(err)` so the caller never renders `undefined`.
 *
 * Previously this helper lived as a local `formatError` in 8 views
 * (5 byte-identical "Variant A" copies and 3 incomplete "Variant B"
 * copies missing the Tauri-union handling). Extracted so error
 * formatting is consistent across all views.
 */
export function formatError(err: unknown, fallback?: string): string {
  if (err && typeof err === 'object' && 'type' in err) {
    const e = err as BdErrorFields & { type: string }
    if (e.type === 'NonZeroExit' && e.stderr) {
      return i18n.t('errors.bdFailed', { stderr: isolate(e.stderr) })
    }
    if (e.message) return e.message
    return messageByType[e.type]?.(e) ?? e.type
  }
  if (err instanceof Error) return err.message
  return fallback ?? String(err)
}

/**
 * Every field any `BdError` variant carries, all optional: errors
 * arrive over IPC (or from mocks) and may be half-formed, so each
 * message falls back to `?` / an empty string instead of rendering
 * `undefined`.
 */
type BdErrorFields = Partial<{
  id: string
  message: string
  path: string
  repo_path: string
  seconds: number
  code: number
  stdout: string
  stderr: string
}>

// Keyed by the full `BdError['type']` union: adding a variant on the
// Rust side makes this table a type error until it gets a message.
const BD_ERROR_MESSAGES: Record<BdError['type'], (e: BdErrorFields) => string> =
  {
    NotFound: e => i18n.t('errors.bd.notFound', { id: isolate(e.id ?? '?') }),
    IoError: e =>
      i18n.t('errors.bd.ioError', { message: isolate(e.message ?? '') }),
    ParseError: e =>
      i18n.t('errors.bd.parseError', { message: isolate(e.message ?? '') }),
    PermissionDenied: e =>
      i18n.t('errors.bd.permissionDenied', { path: isolate(e.path ?? '?') }),
    NotARepo: e =>
      i18n.t('errors.bd.notARepo', { path: isolate(e.path ?? '?') }),
    Timeout: e => i18n.t('errors.bd.timeout', { seconds: e.seconds ?? '?' }),
    AlreadyLocked: e =>
      i18n.t('errors.bd.alreadyLocked', { path: isolate(e.repo_path ?? '?') }),
    BdNotInPath: () => i18n.t('beads.bootstrap.bdNotInPath'),
    SchemaMismatch: e =>
      i18n.t('errors.bd.schemaMismatch', { message: isolate(e.message ?? '') }),
    DoltOnly: e =>
      i18n.t('errors.bd.doltOnly', { message: isolate(e.message ?? '') }),
    NonZeroExit: e => {
      const output = (e.stderr ?? '').trim() || (e.stdout ?? '').trim()
      const code = e.code ?? '?'
      return output
        ? i18n.t('errors.bd.nonZeroExit', { code, output: isolate(output) })
        : i18n.t('errors.bd.nonZeroExitNoOutput', { code })
    },
  }

// String-keyed view for lookups by an untrusted `type` from IPC.
const messageByType: Partial<Record<string, (e: BdErrorFields) => string>> =
  BD_ERROR_MESSAGES

/**
 * Translate a `BdError` (the tagged enum from the Rust side) into a
 * full sentence in the current UI language. Unlike `formatError`,
 * which only surfaces the CLI's own message, this names the failure
 * kind (not found, timeout, permission denied, …) — use it where the
 * error is the primary content, e.g. a failed load.
 *
 * Unknown variants are JSON-serialised so a new Rust variant is still
 * diagnosable; non-bd errors fall back to `Error.message` / `String()`.
 */
export function formatBdError(err: unknown): string {
  if (err && typeof err === 'object' && 'type' in err) {
    const e = err as BdErrorFields & { type: string }
    return messageByType[e.type]?.(e) ?? JSON.stringify(err)
  }
  if (err instanceof Error) return err.message
  return String(err)
}
