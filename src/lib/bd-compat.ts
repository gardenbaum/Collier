/**
 * Which bd versions and JSON schemas Collier supports, and the
 * warnings `BdCompatibilityBanner` shows for anything else.
 */
import type { BdInfo } from '@/lib/bindings'

/** Major version of bd that Collier is built and tested against. */
const SUPPORTED_MAJOR = 1
/** Schema version of bd's JSON output that Collier understands. */
const SUPPORTED_SCHEMA = 1

/** The warnings `info` calls for, as i18n keys with their values. */
export function compatibilityProblems(
  info: Pick<BdInfo, 'version' | 'schema_version'>
): { key: string; values: Record<string, string> }[] {
  const problems: { key: string; values: Record<string, string> }[] = []
  const version = info.version
  if (version && version[0] !== SUPPORTED_MAJOR) {
    problems.push({
      key: 'beads.compat.version',
      values: {
        version: version.join('.'),
        supported: `${SUPPORTED_MAJOR}.x`,
      },
    })
  }
  const schema = info.schema_version
  if (schema !== null && schema !== undefined && schema !== SUPPORTED_SCHEMA) {
    problems.push({
      key: 'beads.compat.schema',
      values: { schema: String(schema), supported: String(SUPPORTED_SCHEMA) },
    })
  }
  return problems
}
