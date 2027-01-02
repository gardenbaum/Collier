import i18n from '@/i18n/config'
import type { BdError } from '@/lib/tauri-bindings'
import { explainBdText } from '@/lib/bd-problems'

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
/**
 * bd 1.5 talking to a server (`bd connect`, `bd remote`): the server
 * does not answer, or it refused the login. Both get a sentence that
 * says what to do instead of bd's transport text.
 */
function serverProblem(texts: (string | undefined)[]): string | null {
  const text = texts.filter(Boolean).join('\n')
  const url = /bd serve at (https?:\/\/[^\s:]+(?::\d+)?)/.exec(text)?.[1]
  if (!url) return null
  if (/answered 401|unauthenticated|answered 403/.test(text))
    return i18n.t('errors.bd.serverLogin', { url })
  if (
    /cannot reach bd serve|connection refused|timed out|no such host/.test(text)
  )
    return i18n.t('errors.bd.serverUnreachable', { url })
  return null
}

/**
 * What a `BdError` means when its text is a known failure: bd's server,
 * the network, the Dolt server, a missing workspace. stdout only counts
 * when there is nothing on stderr: it may hold issue text.
 */
function explainError(e: BdErrorFields): string | null {
  return (
    serverProblem([e.stderr, e.stdout, e.message]) ??
    explainBdText(e.stderr?.trim() || e.message || e.stdout || '')
  )
}

/** A bd server text (`bd_connection`'s `error`), explained when known. */
export function explainServerText(text: string): string {
  return serverProblem([text]) ?? text
}

export function formatError(err: unknown, fallback?: string): string {
  if (err && typeof err === 'object' && 'type' in err) {
    const e = err as BdErrorFields & { type: string }
    const known = explainError(e)
    if (known) return known
    // bd 1.5 over `bd connect`: some operations (Dolt history, branches,
    // remotes, the events journal) need a local database.
    if (
      [e.stderr, e.stdout, e.message].some(
        text =>
          text?.includes('not supported by the http backend') ||
          text?.includes('not supported on a connected workspace')
      )
    ) {
      return i18n.t('errors.bd.notOnServer')
    }
    if (e.type === 'NonZeroExit' && e.stderr) {
      return i18n.t('errors.bdFailed', { stderr: e.stderr })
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
  holder: string
}>

// Keyed by the full `BdError['type']` union: adding a variant on the
// Rust side makes this table a type error until it gets a message.
const BD_ERROR_MESSAGES: Record<BdError['type'], (e: BdErrorFields) => string> =
  {
    NotFound: e => i18n.t('errors.bd.notFound', { id: e.id ?? '?' }),
    IoError: e => i18n.t('errors.bd.ioError', { message: e.message ?? '' }),
    ParseError: e =>
      i18n.t('errors.bd.parseError', { message: e.message ?? '' }),
    PermissionDenied: e =>
      i18n.t('errors.bd.permissionDenied', { path: e.path ?? '?' }),
    NotARepo: e => i18n.t('errors.bd.notARepo', { path: e.path ?? '?' }),
    Timeout: e => i18n.t('errors.bd.timeout', { seconds: e.seconds ?? '?' }),
    AlreadyLocked: e =>
      i18n.t('errors.bd.alreadyLocked', { path: e.repo_path ?? '?' }),
    WriteUnclear: e =>
      i18n.t('errors.bd.writeUnclear', { path: e.repo_path ?? '?' }),
    BdNotInPath: () => i18n.t('errors.bd.bdMissing'),
    SchemaMismatch: e =>
      i18n.t('errors.bd.schemaMismatch', { message: e.message ?? '' }),
    DoltOnly: e => i18n.t('errors.bd.doltOnly', { message: e.message ?? '' }),
    InvalidInput: e => e.message ?? '',
    SchemaGated: () => i18n.t('errors.bd.schemaGated'),
    ClaimHeld: e =>
      i18n.t('errors.bd.claimHeld', {
        id: e.id ?? '?',
        holder: e.holder ?? '?',
      }),
    NonZeroExit: e => {
      const output = (e.stderr ?? '').trim() || (e.stdout ?? '').trim()
      const code = e.code ?? '?'
      return output
        ? i18n.t('errors.bd.nonZeroExit', { code, output: output })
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
    const known = explainError(e)
    if (known) return known
    return messageByType[e.type]?.(e) ?? JSON.stringify(err)
  }
  if (err instanceof Error) return err.message
  return String(err)
}
