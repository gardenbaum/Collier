# Internationalization (i18n)

## Overview

This app uses [react-i18next](https://react.i18next.com/) for internationalization. All user-facing strings, including native menus, are translated from a single source of truth in JSON translation files.

### Key Design Decisions

- **react-i18next**: Industry-standard React i18n library with excellent TypeScript support
- **JSON translation files**: Simple, portable format stored in `/locales/`
- **JavaScript-based native menus**: Menus are built from JavaScript (not Rust) to use the same translation system
- **Left-to-right only**: supported languages are English, German and French. Right-to-left languages are not supported (Arabic was removed in 2026-12 to keep development lean).

## Architecture

```
/locales/
├── en.json              # English (default)
├── de.json              # German
├── fr.json              # French
└── [lang].json          # Additional languages

/src/i18n/
├── config.ts            # i18next configuration
├── i18n.d.ts            # TypeScript type definitions
├── language-init.ts     # System locale detection
└── index.ts             # Exports
```

## Adding New Translatable Strings

### Step 1: Add to Translation File

Add your string to `/locales/en.json`:

```json
{
  "myFeature.title": "My Feature",
  "myFeature.description": "This is my feature description",
  "myFeature.button.save": "Save Changes"
}
```

### Step 2: Use in React Components

```typescript
import { useTranslation } from 'react-i18next'

function MyComponent() {
  const { t } = useTranslation()

  return (
    <div>
      <h1>{t('myFeature.title')}</h1>
      <p>{t('myFeature.description')}</p>
      <button>{t('myFeature.button.save')}</button>
    </div>
  )
}
```

### Step 3: Add to Other Languages

Add the same keys, with real translations, to every other language file (`de.json`, `fr.json`). Do not rely on a `defaultValue` (`t('key', 'English text')`): it hides a missing key and shows English in every language.

### Guard Test

`src/i18n/locale-keys.test.ts` (part of `bun run test`) fails when:

- a literal key in `t('…')`, `i18n.t('…')`, `<Trans i18nKey="…">` or any key-shaped string literal (e.g. a `labelKey: 'beads.issueDetail.tabs.deps'` table) under `src/` is missing from `locales/en.json`;
- the static prefix of a template-literal lookup (``t(`beads.type.${type}`)``) matches no key — the full dynamic key cannot be checked, so keep such lookups backed by a typed map or a closed union;
- `de`/`fr` do not have the same keys as `en`. Plural keys may use any CLDR category of the language, but each plural needs `_other`, which i18next uses as the fallback;
- a translation's `{{placeholders}}` or `<tags>` differ from the English text;
- a translation containing markup is rendered with `t()` instead of `<Trans>`.

## Key Naming Conventions

Use dot notation to organize keys by feature/component:

| Pattern                   | Example                                 | Use Case                |
| ------------------------- | --------------------------------------- | ----------------------- |
| `feature.element`         | `preferences.title`                     | Simple feature strings  |
| `feature.section.element` | `preferences.general.keyboardShortcuts` | Nested sections         |
| `feature.action.verb`     | `commands.openPreferences.label`        | Action labels           |
| `common.word`             | `common.enabled`                        | Shared/reusable strings |
| `toast.type.key`          | `toast.success.preferencesSaved`        | Toast notifications     |
| `menu.item`               | `menu.quit`                             | Native menu items       |

### Naming Rules

1. **Use camelCase** for multi-word segments: `keyboardShortcuts`, not `keyboard-shortcuts`
2. **Be specific**: `preferences.appearance.colorTheme`, not `theme`
3. **Group related strings**: All preference strings under `preferences.*`
4. **Use consistent suffixes**: `.label`, `.description`, `.placeholder` for form elements

## Interpolation

Pass dynamic values using double curly braces:

### Translation File

```json
{
  "menu.about": "About {{appName}}",
  "toast.error.windowCloseFailed": "Failed to close window: {{message}}"
}
```

### Usage

```typescript
t('menu.about', { appName: 'My App' })
// Output: "About My App"

t('toast.error.windowCloseFailed', { message: 'Permission denied' })
// Output: "Failed to close window: Permission denied"
```

## Pluralization

i18next supports pluralization with `_one`, `_other` suffixes:

### Translation File

```json
{
  "items.count_one": "{{count}} item",
  "items.count_other": "{{count}} items"
}
```

### Usage

```typescript
t('items.count', { count: 1 }) // "1 item"
t('items.count', { count: 5 }) // "5 items"
```

## Markup in Translations

Do not put Markdown (`` `code` ``) in translations — it renders literally. Angle-bracket placeholders like `<name>` are parsed as tags too; write them as plain words (`NAME`). Use a tag in the translation and render it with `<Trans>`:

```json
{
  "beads.views.sync.readOnly": "Read-only — sync with <code>bd sync</code> in the terminal"
}
```

```tsx
import { Trans } from 'react-i18next'

;<Trans
  i18nKey="beads.views.sync.readOnly"
  components={{ code: <code className="font-mono" /> }}
/>
```

Every locale must keep the same tags (checked by the guard test).

## Error Messages

Format `BdError` values from Tauri commands with the helpers in `src/lib/error-format.ts`; both translate through `i18n.t`:

- `formatBdError(err)` — a full sentence per variant (`errors.bd.*`), for places where the error is the main content (failed load, recovery).
- `formatError(err, fallback)` — prefers the CLI's own message (`bd failed: <stderr>`, or the variant's `message`) and otherwise uses the `formatBdError` sentence; for inline mutation errors and toasts. Pass a translated `fallback` (used for non-bd errors).

## Adding a New Language

### Step 1: Create Translation File

Copy `/locales/en.json` to `/locales/[lang].json` and translate all strings.

### Step 2: Register in Config

Add a loader to `loaders` in `/src/i18n/config.ts`. Only English is bundled; every other catalog is a dynamic import that i18next's backend loads the first time `changeLanguage` asks for it, so it stays out of the initial bundle:

```typescript
const loaders = {
  en: () => Promise.resolve({ default: en }),
  de: () => import('../../locales/de.json'),
  es: () => import('../../locales/es.json'), // NEW
} as const
```

Always `await i18n.changeLanguage(lng)`: the strings of a non-English language exist only after that promise resolves.

### Step 3: Add the Endonym

Add the language's own name to `languageNames` in the same file; the language picker shows it.

Only left-to-right languages are supported: the app has no RTL layout logic.

## Native Menus

Native menus are built from JavaScript to use the same i18n system as React components.

### Menu Builder Location

See `/src/lib/menu.ts` for the menu builder implementation.

### Adding Menu Items

```typescript
import i18n from '@/i18n/config'

export async function buildAppMenu(): Promise<Menu> {
  const t = i18n.t.bind(i18n)

  const myItem = await MenuItem.new({
    id: 'my-action',
    text: t('menu.myAction'),
    action: handleMyAction,
  })

  // ... add to submenu
}
```

### Automatic Menu Rebuild

Menus are automatically rebuilt when the language changes:

```typescript
// In /src/lib/menu.ts
export function setupMenuLanguageListener(): void {
  i18n.on('languageChanged', async () => {
    await buildAppMenu()
  })
}
```

## System Locale Detection

On app startup, the language is initialized based on:

1. **User's saved preference** (if set in preferences)
2. **System locale** (if we have translations for it)
3. **English** (fallback)

See `/src/i18n/language-init.ts` for the implementation.

## Language Selector

The language selector in Preferences > Appearance allows users to change the language:

```typescript
import { availableLanguages } from '@/i18n/config'
import { useTranslation } from 'react-i18next'

function LanguageSelector() {
  const { i18n } = useTranslation()

  const handleChange = async (lang: string) => {
    await i18n.changeLanguage(lang)
    // Save to preferences...
  }

  return (
    <Select value={i18n.language} onValueChange={handleChange}>
      {availableLanguages.map(lang => (
        <SelectItem key={lang} value={lang}>
          {lang.toUpperCase()}
        </SelectItem>
      ))}
    </Select>
  )
}
```

## TypeScript Support

`i18n.d.ts` registers `en.json` as the resource type. Because the locale files use flat dotted keys (`"preferences.title"`), the compiler does **not** reliably reject unknown keys — the guard test above is what catches them.

## Using Translations Outside React

For non-React contexts (like menu building), import i18n directly:

```typescript
import i18n from '@/i18n/config'

// Get the t function
const t = i18n.t.bind(i18n)
const text = t('menu.about', { appName: 'My App' })

// Or use i18n directly
const currentLanguage = i18n.language
await i18n.changeLanguage('de')
```
