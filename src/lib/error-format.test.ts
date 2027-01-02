import { afterEach, describe, it, expect } from 'vitest'
import i18n from '@/i18n/config'
import { formatBdError, formatError } from './error-format'

describe('formatError', () => {
  describe('Tauri / bd tagged-union errors', () => {
    it('prefixes NonZeroExit stderr with "bd failed: "', () => {
      const err = {
        type: 'NonZeroExit',
        code: 1,
        stdout: '',
        stderr: 'no workspace',
      }
      expect(formatError(err)).toBe('bd failed: no workspace')
    })

    it('falls through when NonZeroExit has no stderr', () => {
      const err = { type: 'NonZeroExit', code: 1, stdout: '', stderr: '' }
      // No `message` either — falls back to the translated variant sentence.
      expect(formatError(err)).toBe('bd exited with code 1')
    })

    it('returns e.message for tagged variants with a message', () => {
      const err = { type: 'WorkspaceNotFound', message: 'no .beads directory' }
      expect(formatError(err)).toBe('no .beads directory')
    })

    it('returns e.message even for NonZeroExit variants (message beats empty stderr)', () => {
      const err = {
        type: 'NonZeroExit',
        code: 1,
        message: 'fallback message',
        stderr: '',
      }
      // The NonZeroExit branch only triggers when stderr is truthy; otherwise
      // we fall through to the message branch.
      expect(formatError(err)).toBe('fallback message')
    })

    it('returns the translated variant sentence when no message and no stderr', () => {
      const err = { type: 'PermissionDenied', path: '/etc' }
      expect(formatError(err)).toBe('Permission denied: /etc')
    })

    it('names the holder of a claim bd refused to reassign', () => {
      expect(
        formatError({ type: 'ClaimHeld', id: 'ws-1', holder: 'agent-ada' })
      ).toContain('agent-ada')
      expect(formatError({ type: 'ClaimHeld' })).toContain('?')
    })

    it('explains operations a bd server connection cannot do', () => {
      expect(
        formatError({
          type: 'NonZeroExit',
          code: 1,
          stderr: '',
          stdout:
            '{"error":"failed to get history: operation \\"History\\" not supported by the http backend"}',
        })
      ).toContain('connected to a bd server')
    })

    it('says what to do when the bd server does not answer', () => {
      expect(
        formatError({
          type: 'NonZeroExit',
          code: 1,
          stdout: '',
          stderr:
            'Error: load custom statuses: cannot reach bd serve at http://127.0.0.1:47992: getContext: TCP connection to 127.0.0.1:47992 refused',
        })
      ).toBe(
        'The bd server at http://127.0.0.1:47992 does not answer. Check that it is running and that you can reach it.'
      )
    })

    it('says how to sign in when the bd server refuses the login', () => {
      const message = formatError({
        type: 'InvalidInput',
        message:
          'connecting to http://h:1: getContext: bd serve at http://h:1 answered 401 unauthenticated: missing or invalid bearer token',
      })
      expect(message).toContain('http://h:1')
      expect(message).toContain('Beads services')
    })

    it('keeps other bd serve texts', () => {
      expect(
        formatError({
          type: 'InvalidInput',
          message: 'bd serve at http://h:1 is fine',
        })
      ).toBe('bd serve at http://h:1 is fine')
    })

    it('returns the type discriminator for unknown variants', () => {
      expect(formatError({ type: 'SomethingNew' })).toBe('SomethingNew')
    })
  })

  describe('Error instances', () => {
    it('returns err.message for a standard Error', () => {
      expect(formatError(new Error('network unreachable'))).toBe(
        'network unreachable'
      )
    })

    it('returns an empty string for an Error with no message', () => {
      expect(formatError(new Error(''))).toBe('')
    })

    it('returns the message for a TypeError', () => {
      expect(formatError(new TypeError('bad shape'))).toBe('bad shape')
    })
  })

  describe('fallback behaviour', () => {
    it('returns the fallback for primitives', () => {
      expect(formatError('boom', 'Something failed')).toBe('Something failed')
      expect(formatError(42, 'Something failed')).toBe('Something failed')
      expect(formatError(null, 'Something failed')).toBe('Something failed')
      expect(formatError(undefined, 'Something failed')).toBe(
        'Something failed'
      )
      expect(formatError(true, 'Something failed')).toBe('Something failed')
    })

    it('returns String(err) when no fallback is supplied', () => {
      expect(formatError('boom')).toBe('boom')
      expect(formatError(42)).toBe('42')
      expect(formatError(null)).toBe('null')
      expect(formatError(undefined)).toBe('undefined')
    })

    it('returns String(err) for non-tagged plain objects when no fallback is supplied', () => {
      // Not a Tauri union (no `type` discriminator) → fall through to
      // String(err), which yields `[object Object]`.
      const obj = { foo: 1 }
      expect(formatError(obj)).toBe('[object Object]')
    })

    it('returns the fallback for non-tagged plain objects when supplied', () => {
      const obj = { foo: 1 }
      expect(formatError(obj, 'Render failed')).toBe('Render failed')
    })
  })

  describe('integration — BdError variants from the Rust side', () => {
    // Mirrors the actual BdError enum shape surfaced via tauri-specta.
    // We test the most common variants the views encounter.

    it('formats WorkspaceNotFound', () => {
      expect(
        formatError(
          { type: 'WorkspaceNotFound', message: 'no .beads directory' },
          'fallback'
        )
      ).toBe('no .beads directory')
    })

    it('formats NotBeadsRepo', () => {
      expect(
        formatError(
          { type: 'NotBeadsRepo', message: 'cwd is not a beads repo' },
          'fallback'
        )
      ).toBe('cwd is not a beads repo')
    })

    it('formats InvalidInput', () => {
      expect(
        formatError(
          { type: 'InvalidInput', message: 'title is required' },
          'fallback'
        )
      ).toBe('title is required')
    })

    it('formats a NonZeroExit with stderr from a real bd command failure', () => {
      const err = {
        type: 'NonZeroExit',
        code: 1,
        stdout: '',
        stderr: 'no workspace',
      }
      // The mutation views rely on this prefix so the toast/alert surfaces
      // a hint about the CLI failure source — the user reads "bd failed:"
      // and knows where to look.
      expect(formatError(err, 'Action failed.')).toBe('bd failed: no workspace')
    })
  })

  describe('priority order — which branch wins for an unusual shape', () => {
    it('prefers NonZeroExit+stderr over the message field', () => {
      const err = {
        type: 'NonZeroExit',
        message: 'ignored',
        stderr: 'real stderr',
      }
      expect(formatError(err)).toBe('bd failed: real stderr')
    })

    it('prefers the message field over the type discriminator', () => {
      const err = { type: 'SomeVariant', message: 'specific message' }
      expect(formatError(err)).toBe('specific message')
    })

    it('prefers the type discriminator over the fallback for tagged objects', () => {
      const err = { type: 'SomeVariant' }
      expect(formatError(err, 'fallback')).toBe('SomeVariant')
    })

    it('prefers the fallback over String(err) for unrecognised shapes', () => {
      expect(formatError({ random: 'object' }, 'render failed')).toBe(
        'render failed'
      )
    })
  })
})

describe('formatBdError', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en')
  })

  it.each([
    [{ type: 'NotFound', id: 'beads-9' }, 'Not found: beads-9'],
    [{ type: 'IoError', message: 'disk full' }, 'I/O error: disk full'],
    [
      { type: 'ParseError', message: 'bad json' },
      'Could not parse bd output: bad json',
    ],
    [{ type: 'PermissionDenied', path: '/etc' }, 'Permission denied: /etc'],
    [{ type: 'NotARepo', path: '/tmp' }, 'Not a Beads repository: /tmp'],
    [{ type: 'Timeout', seconds: 30 }, 'Operation timed out after 30 s'],
    [{ type: 'AlreadyLocked', repo_path: '/r' }, 'Repository is locked: /r'],
    [
      { type: 'BdNotInPath' },
      'bd was not found. Install it, or set its path in Settings › General.',
    ],
    [{ type: 'SchemaMismatch', message: 'v9' }, 'Schema mismatch: v9'],
    [
      { type: 'DoltOnly', message: 'vc log' },
      'Only supported with the Dolt backend: vc log',
    ],
    [
      { type: 'NonZeroExit', code: 2, stdout: '', stderr: '  boom \n' },
      'bd exited with code 2: boom',
    ],
    [
      { type: 'NonZeroExit', code: 2, stdout: 'from stdout', stderr: ' ' },
      'bd exited with code 2: from stdout',
    ],
    [
      { type: 'NonZeroExit', code: 1, stdout: '', stderr: '' },
      'bd exited with code 1',
    ],
  ])('formats %o', (err, expected) => {
    expect(formatBdError(err)).toBe(expected)
  })

  it('never renders undefined for half-formed variants', () => {
    expect(formatBdError({ type: 'NotFound' })).toBe('Not found: ?')
    expect(formatBdError({ type: 'Timeout' })).toBe(
      'Operation timed out after ? s'
    )
    expect(formatBdError({ type: 'NonZeroExit' })).toBe('bd exited with code ?')
  })

  it('serialises unknown variants so they stay diagnosable', () => {
    expect(formatBdError({ type: 'SomethingNew', payload: 42 })).toBe(
      '{"type":"SomethingNew","payload":42}'
    )
  })

  it('falls back to Error.message and String() for non-bd errors', () => {
    expect(formatBdError(new Error('disk on fire'))).toBe('disk on fire')
    expect(formatBdError('plain')).toBe('plain')
    expect(formatBdError(null)).toBe('null')
  })

  it('follows the active UI language', async () => {
    await i18n.changeLanguage('de')
    expect(formatBdError({ type: 'PermissionDenied', path: '/etc' })).toBe(
      'Zugriff verweigert: /etc'
    )
    expect(
      formatError({ type: 'NonZeroExit', code: 1, stdout: '', stderr: 'x' })
    ).toBe('bd fehlgeschlagen: x')
  })
})
