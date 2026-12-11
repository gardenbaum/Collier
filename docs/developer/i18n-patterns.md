# Internationalization (i18n)

## Overview

This app uses [react-i18next](https://react.i18next.com/) for internationalization. All user-facing strings, including native menus, are translated from a single source of truth in JSON translation files.

### Key Design Decisions

- **react-i18next**: Industry-standard React i18n library with excellent TypeScript support
- **JSON translation files**: Simple, portable format stored in `/locales/`
- **JavaScript-based native menus**: Menus are built from JavaScript (not Rust) to use the same translation system
- **RTL support**: CSS uses logical properties for automatic RTL layout

## Architecture

```
/locales/
├── en.json              # English (default)
├── ar.json              # Arabic (RTL example)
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

Add the same keys, with real translations, to every other language file (`de.json`, `fr.json`, `ar.json`). Do not rely on a `defaultValue` (`t('key', 'English text')`): it hides a missing key and shows English in every language.

### Guard Test

`src/i18n/locale-keys.test.ts` (part of `bun run test`) fails when:

- a literal key in `t('…')`, `i18n.t('…')`, `<Trans i18nKey="…">` or any key-shaped string literal (e.g. a `labelKey: 'beads.issueDetail.tabs.deps'` table) under `src/` is missing from `locales/en.json`;
- the static prefix of a template-literal lookup (``t(`beads.type.${type}`)``) matches no key — the full dynamic key cannot be checked, so keep such lookups backed by a typed map or a closed union;
- `de`/`fr`/`ar` do not have the same keys as `en`. Plural keys may use any CLDR category of the language (Arabic: `_zero` … `_other`), but each plural needs `_other`, which i18next uses as the fallback;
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
  components={{ code: <code dir="ltr" className="font-mono" /> }}
/>
```

`dir="ltr"` keeps the command in order inside RTL text. Every locale must keep the same tags (checked by the guard test).

## Error Messages

Format `BdError` values from Tauri commands with the helpers in `src/lib/error-format.ts`; both translate through `i18n.t`:

- `formatBdError(err)` — a full sentence per variant (`errors.bd.*`), for places where the error is the main content (failed load, recovery).
- `formatError(err, fallback)` — prefers the CLI's own message (`bd failed: <stderr>`, or the variant's `message`) and otherwise uses the `formatBdError` sentence; for inline mutation errors and toasts. Pass a translated `fallback` (used for non-bd errors).

## Adding a New Language

### Step 1: Create Translation File

Copy `/locales/en.json` to `/locales/[lang].json` and translate all strings.

### Step 2: Register in Config

Update `/src/i18n/config.ts`:

```typescript
import en from '../../locales/en.json'
import ar from '../../locales/ar.json'
import es from '../../locales/es.json' // NEW

const resources = {
  en: { translation: en },
  ar: { translation: ar },
  es: { translation: es }, // NEW
}
```

### Step 3: Add RTL Support (if applicable)

If the language is RTL, add it to the `rtlLanguages` array:

```typescript
const rtlLanguages = ['ar', 'he', 'fa', 'ur'] // Add your RTL language
```

## RTL Language Support

### Automatic Direction Switching

The i18n config automatically updates `document.documentElement.dir` when the language changes:

```typescript
// In /src/i18n/config.ts
i18n.on('languageChanged', lng => {
  const dir = rtlLanguages.includes(lng) ? 'rtl' : 'ltr'
  document.documentElement.dir = dir
  document.documentElement.lang = lng
})
```

### CSS Logical Properties

Use CSS logical properties instead of physical properties for automatic RTL support:

| Physical (avoid) | Logical (use)                         |
| ---------------- | ------------------------------------- |
| `left`           | `start` or `inset-inline-start`       |
| `right`          | `end` or `inset-inline-end`           |
| `margin-left`    | `margin-inline-start` or `ms-*`       |
| `margin-right`   | `margin-inline-end` or `me-*`         |
| `padding-left`   | `padding-inline-start` or `ps-*`      |
| `padding-right`  | `padding-inline-end` or `pe-*`        |
| `text-left`      | `text-start`                          |
| `text-right`     | `text-end`                            |
| `border-left`    | `border-s-*` or `border-inline-start` |
| `border-right`   | `border-e-*` or `border-inline-end`   |

### Example

```tsx
// ❌ BAD: Physical properties break in RTL
<div className="text-left pl-4 mr-2">

// ✅ GOOD: Logical properties work in both LTR and RTL
<div className="text-start ps-4 me-2">
```

### User Content: `dir="auto"`

Logical properties mirror the layout, but the text itself still follows the page direction. User-entered values that are usually Latin — issue titles, assignees (often e-mail addresses), authors, actors, external refs — get their runs reordered by the bidi algorithm in an RTL UI, and an ellipsis clips the wrong end (an e-mail assignee showed up as `…ithub.com+25006255`).

Isolate such a value so its direction comes from its own first strong character:

- **Truncating, full-width element** (flex child with `overflow: hidden; text-overflow: ellipsis`): `dir="auto"` on the element, so it truncates at its own end. `dir` also changes `text-align: start`, so a Latin title would jump to the left edge of an RTL row — add `textAlign: 'match-parent'` (Tailwind: `[text-align:match-parent]`) to keep the row's alignment.
- **Anywhere else** (inline text, block headings, `<dd>`): wrap the value in `<bdi>`. It isolates the text without changing the surrounding element's alignment.

```tsx
// ✅ GOOD: truncating title keeps its own direction, the row's alignment,
// and clips at its own end
<span dir="auto" style={{ ...titleTextStyle, textAlign: 'match-parent' }}>
  {issue.title}
</span>

// ✅ GOOD: non-truncating value
<h1 style={titleStyle}>
  <bdi>{issue.title}</bdi>
</h1>
```

Apply it to the innermost element holding only the value (not to a row or label that also contains translated text).

Interpolated values in translated messages (CLI output, paths in `errors.bd.*`) are wrapped in Unicode isolates (U+2068 … U+2069) by `src/lib/error-format.ts` when the UI is RTL.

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
await i18n.changeLanguage('ar')
```

## Testing with RTL

To test RTL layout:

1. Open Preferences > Appearance
2. Change language to Arabic (ar)
3. Verify layout mirrors correctly
4. Check all text alignment uses logical properties
