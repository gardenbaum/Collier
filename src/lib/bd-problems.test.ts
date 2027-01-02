import { describe, expect, it } from 'vitest'
import { explainBdText } from './bd-problems'
import { formatBdError, formatError } from './error-format'

describe('explainBdText', () => {
  it.each([
    [
      'Error: failed to open Dolt store: Dolt server unreachable at db.example.com:3307: dial tcp: lookup db.example.com on 192.0.2.1:53: no such host',
      'The Dolt server db.example.com cannot be found: its name does not resolve.',
    ],
    [
      'Dolt server unreachable at 127.0.0.1:3307: dial tcp 127.0.0.1:3307: connect: connection refused',
      'No Dolt server answers at 127.0.0.1:3307 (connection refused).',
    ],
    [
      'Dolt server unreachable at 10.0.0.9:3307: dial tcp 10.0.0.9:3307: connectex: No connection could be made because the target machine actively refused it.',
      'No Dolt server answers at 10.0.0.9:3307 (connection refused).',
    ],
    [
      'Dolt server unreachable at 10.0.0.9:3307: dial tcp 10.0.0.9:3307: i/o timeout',
      'The Dolt server at 10.0.0.9:3307 does not answer (timed out).',
    ],
    [
      "failed to open Dolt store: Error 1045 (28000): Access denied for user 'root'",
      'The Dolt server refused the login as root.',
    ],
    [
      'Database "app" not found on server at db.example.com:3307.',
      'The database app does not exist on the Dolt server.',
    ],
    [
      'tls: failed to verify certificate: x509: certificate has expired',
      'The encrypted connection failed (tls: failed to verify certificate: x509: certificate has expired).',
    ],
    [
      'Error: failed to open database: dolt circuit breaker is open: server appears down, failing fast (cooldown 5s)',
      'The Dolt server is not reachable.',
    ],
    [
      'Dolt server unreachable at 10.0.0.9:3307: dial tcp 10.0.0.9:3307: connect: no route to host',
      'There is no network route to the Dolt server at 10.0.0.9:3307.',
    ],
    [
      'Get "https://api.example.com/x": dial tcp 192.0.2.7:443: connect: network is unreachable',
      'There is no network route to 192.0.2.7:443.',
    ],
    [
      'Get "https://api.example.com/x": context deadline: i/o timeout',
      'The server at api.example.com does not answer (timed out).',
    ],
    ["Error 1049: Unknown database 'app'", 'The database app does not exist'],
    ['database is locked', 'Another bd process is using the database'],
    ['write .beads/x: no space left on device', 'The disk is full.'],
    [
      'Error: no beads database found',
      'This folder has no Beads database yet.',
    ],
  ])('%s', (text, start) => {
    expect(explainBdText(text)?.startsWith(start)).toBe(true)
  })

  it('blames the Dolt server only when bd does', () => {
    expect(
      explainBdText(
        'Get "https://api.example.com/x": dial tcp: lookup api.example.com: no such host'
      )
    ).toMatch(/^The server api\.example\.com cannot be found/)
  })

  it("keeps bd's text when it cannot say more", () => {
    expect(explainBdText('boom')).toBeNull()
    expect(explainBdText('i/o timeout')).toBeNull()
    expect(
      explainBdText("code = Unauthenticated desc = Access denied for user 'x'")
    ).toBeNull()
  })

  it('reaches both error formatters, but never reads issue text as a cause', () => {
    const error = {
      type: 'NonZeroExit',
      code: 1,
      stdout: '',
      stderr: 'Error: no beads database found',
    }
    expect(formatError(error)).toMatch(/^This folder has no Beads database/)
    expect(formatBdError(error)).toMatch(/^This folder has no Beads database/)
    expect(
      formatError({
        ...error,
        stdout: 'issue: database is locked',
        stderr: 'boom',
      })
    ).toBe('bd failed: boom')
  })
})
