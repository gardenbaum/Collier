import i18n from '@/i18n/config'

/**
 * Failures bd passes through from Go's network, TLS and Dolt layers,
 * and a few workspace states, turned into a sentence that names the
 * cause and the next step.
 *
 * bd talks to more than its Dolt server (Dolt remotes, GitHub, Jira,
 * …) and all of them fail with the same Go texts, so a sentence only
 * blames the Dolt server when bd's text does.
 */
interface KnownProblem {
  pattern: RegExp
  /** `null`: this text cannot be explained after all. */
  explain: (match: RegExpExecArray, text: string) => string | null
}

const isDoltServer = (text: string) => /dolt server|dolt store/i.test(text)

/** `host:port` of the server bd could not reach, as its text names it. */
function serverAddress(text: string): string | null {
  return (
    /unreachable at (\S+:\d+)/i.exec(text)?.[1] ??
    /dial tcp (\S+:\d+)/i.exec(text)?.[1] ??
    /https?:\/\/([^\s/"']+)/i.exec(text)?.[1] ??
    null
  )
}

/** A network failure with a Dolt-server and a general wording. */
function network(kind: 'refused' | 'timeout' | 'noRoute') {
  return (_match: RegExpExecArray, text: string) => {
    const address = serverAddress(text)
    if (!address) return null
    return i18n.t(
      isDoltServer(text)
        ? `errors.bd.doltServer.${kind}`
        : `errors.bd.network.${kind}`,
      { address }
    )
  }
}

const KNOWN_PROBLEMS: KnownProblem[] = [
  {
    // `dial tcp: lookup db.example.com on 10.0.0.1:53: no such host`
    pattern:
      /lookup ([^\s:]+)(?: on \S+)?: (?:.*: )?(?:no such host|server misbehaving|temporary failure in name resolution|i\/o timeout)/i,
    explain: (match, text) =>
      i18n.t(
        isDoltServer(text)
          ? 'errors.bd.doltServer.hostNotFound'
          : 'errors.bd.network.hostNotFound',
        { host: match[1] }
      ),
  },
  {
    pattern: /connection refused|actively refused/i,
    explain: network('refused'),
  },
  {
    pattern:
      /i\/o timeout|(?:operation|connection) timed out|did not properly respond/i,
    explain: network('timeout'),
  },
  {
    pattern:
      /network is unreachable|no route to host|host is down|unreachable (?:host|network)/i,
    explain: network('noRoute'),
  },
  {
    // bd stopped trying and the runner found no cause either.
    pattern: /circuit breaker is open/i,
    explain: () => i18n.t('errors.bd.doltServer.down'),
  },
  {
    // MySQL's login error. A Dolt remote answers `Unauthenticated`
    // instead and has its own hint (`remote-sync`).
    pattern: /Access denied for user '([^']+)'/i,
    explain: (match, text) =>
      /unauthenticated/i.test(text)
        ? null
        : i18n.t('errors.bd.doltServer.login', { user: match[1] }),
  },
  {
    pattern: /(?:x509|tls): .+/i,
    explain: match => i18n.t('errors.bd.network.tls', { detail: match[0] }),
  },
  {
    pattern:
      /Database "([^"]+)" not found on server|Unknown database '([^']+)'/i,
    explain: match =>
      i18n.t('errors.bd.doltServer.databaseMissing', {
        name: match[1] ?? match[2],
      }),
  },
  {
    pattern: /no beads database found|no active beads workspace/i,
    explain: () => i18n.t('errors.bd.noWorkspace'),
  },
  {
    pattern: /database is locked/i,
    explain: () => i18n.t('errors.bd.databaseLocked'),
  },
  {
    pattern: /no space left on device|not enough space on the disk/i,
    explain: () => i18n.t('errors.bd.diskFull'),
  },
]

/** The explanation of a bd failure text, or `null` to keep bd's own. */
export function explainBdText(text: string): string | null {
  for (const { pattern, explain } of KNOWN_PROBLEMS) {
    const match = pattern.exec(text)
    const sentence = match && explain(match, text)
    if (sentence) return sentence
  }
  return null
}
