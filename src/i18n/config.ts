import i18n, { type BackendModule } from 'i18next'
import { initReactI18next } from 'react-i18next'
import en from '../../locales/en.json'

/**
 * English is bundled (the fallback, and the language of the first
 * frame); the other catalogs load when `changeLanguage` first asks for
 * them, so they stay out of the initial bundle (wave 2027: each
 * catalog is some 20 KB gzipped).
 */
const loaders = {
  en: () => Promise.resolve({ default: en }),
  de: () => import('../../locales/de.json'),
  fr: () => import('../../locales/fr.json'),
} as const

const lazyCatalogs: BackendModule = {
  type: 'backend',
  init: () => undefined,
  read(language, _namespace, callback) {
    const load = loaders[language as keyof typeof loaders]
    if (!load) {
      callback(null, {})
      return
    }
    load().then(
      module => callback(null, module.default),
      (error: unknown) => callback(error as Error, null)
    )
  },
}

/**
 * Endonym per supported language, shown in the language picker.
 * `satisfies` makes a missing entry for a registered locale a type error.
 */
export const languageNames: Readonly<Record<string, string>> = {
  en: 'English',
  de: 'Deutsch',
  fr: 'Français',
} satisfies Record<keyof typeof loaders, string>

void i18n
  .use(lazyCatalogs)
  .use(initReactI18next)
  .init({
    resources: { en: { translation: en } },
    partialBundledLanguages: true,
    lng: 'en',
    fallbackLng: 'en',
    interpolation: {
      escapeValue: false, // React already escapes
    },
  })

// Keep `<html lang>` in sync with the UI language
i18n.on('languageChanged', lng => {
  document.documentElement.lang = lng
})

export default i18n

// Export for use in non-React contexts (like menu building)
export { i18n }

// Helper to get available languages
export const availableLanguages = Object.keys(loaders)
