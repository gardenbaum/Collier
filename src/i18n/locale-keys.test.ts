/**
 * Guard test for translation keys.
 *
 * 1. Every literal key the app looks up (`t('…')`, `i18n.t('…')`,
 *    `<Trans i18nKey="…">`, and key-shaped string literals such as
 *    `labelKey: 'beads.issueDetail.tabs.deps'`) must exist in
 *    `locales/en.json`. A missing key otherwise renders the raw key or a
 *    stale English `defaultValue` in every language.
 * 2. Every other locale must provide the same keys with the same
 *    `{{placeholders}}` and markup tags as English. Plural keys may use any
 *    category the language's CLDR rules define (Arabic: zero … other),
 *    but always need `_other`, which i18next falls back to.
 *
 * Template-literal lookups (`t(`beads.type.${type}`)`) cannot be checked
 * exactly; the test only asserts that their static prefix matches at
 * least one key.
 */
import { describe, expect, it } from 'vitest'
import en from '../../locales/en.json'
import de from '../../locales/de.json'
import fr from '../../locales/fr.json'
import ar from '../../locales/ar.json'

type LocaleJson = Record<string, unknown>

const PLURAL_SUFFIX = /_(zero|one|two|few|many|other)$/

/** Flatten nested locale objects into dotted keys (i18next resolves both). */
function flatten(
  obj: LocaleJson,
  prefix = '',
  out = new Map<string, string>()
) {
  for (const [key, value] of Object.entries(obj)) {
    if (typeof value === 'string') out.set(prefix + key, value)
    else flatten(value as LocaleJson, `${prefix}${key}.`, out)
  }
  return out
}

const enKeys = flatten(en)
const pluralBases = new Set(
  [...enKeys.keys()]
    .filter(key => PLURAL_SUFFIX.test(key))
    .map(key => key.replace(PLURAL_SUFFIX, ''))
)

const sources = import.meta.glob<string>(
  ['../**/*.{ts,tsx}', '!../**/*.test.{ts,tsx}', '!../test/**'],
  { query: '?raw', import: 'default', eager: true }
)

const namespaces = [...new Set([...enKeys.keys()].map(k => k.split('.')[0]))]
const T_CALL = /(?<![\w$.])(?:i18n\.)?t\(\s*(['"])([^'"\\\n]+)\1/g
const TRANS_KEY = /i18nKey=\{?\s*(['"])([^'"\\\n]+)\1/g
const KEY_LITERAL = new RegExp(
  String.raw`(['"])((?:${namespaces.join('|')})\.[\w.]*\w)\1`,
  'g'
)
const TEMPLATE_T_CALL = /(?<![\w$.])(?:i18n\.)?t\(\s*`([^`$]*)\$\{/g

function collect(pattern: RegExp, group: number) {
  const found = new Map<string, Set<string>>()
  for (const [file, source] of Object.entries(sources)) {
    for (const match of source.matchAll(pattern)) {
      const key = match[group] ?? ''
      const files = found.get(key) ?? new Set<string>()
      files.add(file.replace(/^\.\.\//, 'src/'))
      found.set(key, files)
    }
  }
  return found
}

function missingFrom(found: Map<string, Set<string>>) {
  return [...found]
    .filter(([key]) => !enKeys.has(key) && !pluralBases.has(key))
    .map(([key, files]) => `${key} (${[...files].join(', ')})`)
    .sort()
}

describe('translation keys used in source', () => {
  it('scans the application sources', () => {
    // Guards the glob itself: an empty match set would make every
    // assertion below pass vacuously.
    expect(Object.keys(sources).length).toBeGreaterThan(50)
    expect(collect(T_CALL, 2).size).toBeGreaterThan(100)
  })

  it('finds every literal t()/i18n.t()/<Trans> key in en.json', () => {
    expect(missingFrom(collect(T_CALL, 2))).toEqual([])
    expect(missingFrom(collect(TRANS_KEY, 2))).toEqual([])
  })

  it('finds every key-shaped string literal in en.json', () => {
    // Covers indirect lookups (`labelKey` tables, ternaries inside t()).
    expect(missingFrom(collect(KEY_LITERAL, 2))).toEqual([])
  })

  it('resolves the static prefix of every template-literal lookup', () => {
    const unresolved = [...collect(TEMPLATE_T_CALL, 1).keys()].filter(
      prefix => ![...enKeys.keys()].some(key => key.startsWith(prefix))
    )
    expect(unresolved).toEqual([])
  })

  it('renders translations that contain markup only through <Trans>', () => {
    // `t()` returns `<code>` tags as literal text; such keys need
    // `<Trans i18nKey components>` to become elements.
    const markupKeys = [...enKeys].filter(([, value]) => /<\w+>/.test(value))
    expect(markupKeys.length).toBeGreaterThan(0)
    const viaT = collect(T_CALL, 2)
    const viaTrans = collect(TRANS_KEY, 2)
    for (const [key] of markupKeys) {
      expect(viaT.get(key), `t('${key}')`).toBeUndefined()
      expect(viaTrans.has(key), `<Trans i18nKey="${key}">`).toBe(true)
    }
  })
})

// `{{vars}}` and `<tags>` a translation must carry over from English.
const PLACEHOLDER = /\{\{\s*([\w.]+)\s*\}\}|<(\/?\w+)\s*\/?>/g

describe.each([
  ['de', de],
  ['fr', fr],
  ['ar', ar],
] as const)('%s locale', (lang, json) => {
  const keys = flatten(json)
  const categories = new Intl.PluralRules(lang).resolvedOptions()
    .pluralCategories

  it('has the same non-plural keys as en.json', () => {
    const [localePlain, enPlain] = [keys, enKeys].map(map =>
      [...map.keys()].filter(key => !PLURAL_SUFFIX.test(key)).sort()
    )
    expect(localePlain).toEqual(enPlain)
  })

  it('has every plural key, using only categories the language defines', () => {
    const bases = new Set<string>()
    for (const key of keys.keys()) {
      const suffix = PLURAL_SUFFIX.exec(key)?.[1]
      if (!suffix) continue
      expect(categories, key).toContain(suffix)
      bases.add(key.replace(PLURAL_SUFFIX, ''))
    }
    expect([...bases].sort()).toEqual([...pluralBases].sort())
    for (const base of pluralBases) {
      expect(keys.has(`${base}_other`), `${base}_other`).toBe(true)
    }
  })

  it('keeps the placeholders and markup of the English text', () => {
    const mismatches: string[] = []
    for (const [key, value] of keys) {
      const english =
        enKeys.get(key) ?? enKeys.get(key.replace(PLURAL_SUFFIX, '_other'))
      if (english === undefined) continue
      const [own, reference] = [value, english].map(text =>
        [...text.matchAll(PLACEHOLDER)]
          .map(m => m[1] ?? `<${m[2]}>`)
          .sort()
          .join()
      )
      if (own !== reference) mismatches.push(key)
    }
    expect(mismatches).toEqual([])
  })
})
