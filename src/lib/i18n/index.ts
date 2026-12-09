/**
 * i18n configuration — internationalization framework.
 *
 * Usage in components:
 *   import { useTranslation } from 'react-i18next'
 *   const { t } = useTranslation()
 *   <p>{t('empty.noBlocks')}</p>
 *
 * The English string catalog lives in sibling namespace files
 * (common.ts, agenda.ts, editor.ts, …). Each exports a flat
 * `Record<string, string>` of dotted keys. They are merged
 * verbatim into a single `en.translation` resource here. English is
 * statically bundled because it is `fallbackLng`, and a fallback that has
 * to be loaded is a fallback that can fail. Every other locale lives under
 * `src/lib/i18n/<locale>/` and arrives via `loadLocale()` in `set-locale.ts`.
 *
 * To add a new key: pick the namespace file that matches the key's first
 * segment, add the entry there under a `// Translators:` note saying where it
 * appears (`translator-context.test.ts`), and add its translation to the same file in
 * every base-locale directory (`de/`, `es/`, `fr/`, …) in the same change —
 * `locale-catalogs.test.ts` fails on a key any of them lacks. English is the
 * source of truth for wording. A plural is always an explicit `_one` /
 * `_other` pair: i18next falls back from a form a locale lacks (Spanish
 * `_many`) to the bare key before `_other`, so a bare key doubling as the
 * singular would render "1000000 bloque". Do NOT hand-roll a locale resource
 * outside the registry in `locales.ts`, and do NOT build a parallel resource
 * tree next to the namespace files.
 */

import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'

import { agenda } from '@/lib/i18n/agenda'
import { block } from '@/lib/i18n/block'
import { common } from '@/lib/i18n/common'
import { editor } from '@/lib/i18n/editor'
import { errors } from '@/lib/i18n/errors'
import { history } from '@/lib/i18n/history'
import { DEFAULT_LOCALE } from '@/lib/i18n/locales'
import { pages } from '@/lib/i18n/pages'
import { properties } from '@/lib/i18n/properties'
import { references } from '@/lib/i18n/references'
import { settings } from '@/lib/i18n/settings'
import { shortcuts } from '@/lib/i18n/shortcuts'
import { sync } from '@/lib/i18n/sync'
import { toolbar } from '@/lib/i18n/toolbar'

declare const uiCopyBrand: unique symbol

/**
 * Text written for the user: what `t()` returns, and what
 * `formatErrorForDisplay` makes of a caught error. Error surfaces (`notify.error`,
 * `ListErrorState`) take this or the error itself, never a bare `string`, so a
 * raw `err.message` or `String(err)` cannot reach one.
 */
export type UiCopy = string & { readonly [uiCopyBrand]: true }

declare module 'i18next' {
  interface CustomTypeOptions {
    // Mirrors the runtime option below; without it the types split a flat
    // `journal.today` key into a path and fall back to a bare `string`.
    keySeparator: false
    resources: { translation: Record<string, UiCopy> }
  }
}

const translation: Record<string, string> = {
  ...common,
  ...errors,
  ...toolbar,
  ...block,
  ...agenda,
  ...editor,
  ...pages,
  ...properties,
  ...references,
  ...history,
  ...sync,
  ...shortcuts,
  ...settings,
}

const resources = {
  en: {
    translation,
  },
}

// No backend plugin and no async resource loading — the resources above are
// inline, so `init` resolves on its own and cannot reject.
void i18n.use(initReactI18next).init({
  resources,
  lng: DEFAULT_LOCALE,
  fallbackLng: DEFAULT_LOCALE,
  // Every catalog key is flat (`journal.today` is one key, not a path), so a
  // lookup must not split on '.': the default walks a nested path that never
  // exists and then searches the flat keys, on every `t()` call (#5440).
  keySeparator: false,
  interpolation: {
    escapeValue: false, // React already escapes
  },
})

/**
 * #4555 — keep `document.documentElement.lang` in sync with the resolved
 * i18next language, instead of the `lang="en"` `index.html` hardcodes at
 * build time and nothing in `src/` ever updated. Without this, every AT
 * announces content with English phonetics regardless of the actual page
 * language.
 *
 * Set once immediately below (this module is imported synchronously before
 * React renders — see `src/main.tsx`) and again on every `languageChanged`
 * event, mirroring the write-on-change DOM-applying-preference pattern
 * `useTheme.ts` uses for theme classes (a `useEffect` keyed on the resolved
 * value). This module can't use that hook shape — it runs before any
 * component mounts and must own the FIRST paint, not just react to later
 * ones — so it subscribes directly to i18next's own event bus instead,
 * which is available immediately after `init()` and needs no React tree.
 */
function applyDocumentLang(lng: string): void {
  if (typeof document === 'undefined') return
  document.documentElement.lang = lng
}
applyDocumentLang(i18n.language)
i18n.on('languageChanged', applyDocumentLang)

/** Standalone translation function — safe to call outside React components. */
export const t = i18n.t.bind(i18n)

export { i18n }
