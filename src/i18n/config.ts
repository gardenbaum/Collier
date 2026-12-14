import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import en from '../../locales/en.json'
import de from '../../locales/de.json'
import fr from '../../locales/fr.json'

const resources = {
  en: { translation: en },
  de: { translation: de },
  fr: { translation: fr },
}

/**
 * Endonym per supported language, shown in the language picker.
 * `satisfies` makes a missing entry for a registered locale a type error.
 */
export const languageNames: Readonly<Record<string, string>> = {
  en: 'English',
  de: 'Deutsch',
  fr: 'Français',
} satisfies Record<keyof typeof resources, string>

i18n.use(initReactI18next).init({
  resources,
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
export const availableLanguages = Object.keys(resources)
