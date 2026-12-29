/**
 * The Spanish catalog — the whole of it, in one lazily-loaded chunk.
 *
 * Reached only through `loadLocale('es')` in `src/lib/i18n/set-locale.ts`,
 * which `import()`s this module. Nothing imports it statically, so Rolldown
 * emits it as its own chunk and an English user never downloads or parses a
 * byte of it. Same trick, and the same reason, as the emoji dataset in
 * `src/components/EmojiPicker/EmojiPicker.tsx`: this is a same-bundle
 * dynamic `import()`, not a network fetch — Tauri serves everything from
 * disk, so there is no offline failure mode.
 *
 * Complete: every namespace file mirrors its English sibling key for key,
 * and `locale-catalogs.test.ts` fails on a missing one. Register and voice:
 * `tú`, sentence case, neutral Spanish (no Spain- or Latin-America-specific
 * vocabulary). A regional variant (`es-419`) would overlay this catalog with
 * only the keys whose wording differs.
 *
 * The `date-fns` Spanish locale is registered here, into the leaf registry
 * in `locales.ts`, for exactly the same reason the strings live here: a
 * static import would put Spanish month and weekday vocabulary in the
 * startup chunk for every user. Registering it from inside this chunk keeps
 * UI language and date language switching together, in one payload.
 */

import { es as esDateFns } from 'date-fns/locale/es'

import { agenda } from '@/lib/i18n/es/agenda'
import { announce } from '@/lib/i18n/es/announce'
import { block } from '@/lib/i18n/es/block'
import { boot } from '@/lib/i18n/es/boot'
import { canvas } from '@/lib/i18n/es/canvas'
import { common } from '@/lib/i18n/es/common'
import { contextMenu } from '@/lib/i18n/es/context-menu'
import { data } from '@/lib/i18n/es/data'
import { editor } from '@/lib/i18n/es/editor'
import { embed } from '@/lib/i18n/es/embed'
import { errors } from '@/lib/i18n/es/errors'
import { graph } from '@/lib/i18n/es/graph'
import { history } from '@/lib/i18n/es/history'
import { integrity } from '@/lib/i18n/es/integrity'
import { journal } from '@/lib/i18n/es/journal'
import { pageBrowser } from '@/lib/i18n/es/page-browser'
import { pageHeader } from '@/lib/i18n/es/page-header'
import { pageProperty } from '@/lib/i18n/es/page-property'
import { pageSource } from '@/lib/i18n/es/page-source'
import { pages } from '@/lib/i18n/es/pages'
import { palette } from '@/lib/i18n/es/palette'
import { properties } from '@/lib/i18n/es/properties'
import { references } from '@/lib/i18n/es/references'
import { search } from '@/lib/i18n/es/search'
import { settings } from '@/lib/i18n/es/settings'
import { shortcuts } from '@/lib/i18n/es/shortcuts'
import { sidebar } from '@/lib/i18n/es/sidebar'
import { space } from '@/lib/i18n/es/space'
import { sync } from '@/lib/i18n/es/sync'
import { tabs } from '@/lib/i18n/es/tabs'
import { tags } from '@/lib/i18n/es/tags'
import { templates } from '@/lib/i18n/es/templates'
import { toolbar } from '@/lib/i18n/es/toolbar'
import { registerDateLocale } from '@/lib/i18n/locales'

registerDateLocale('es', esDateFns)

export const es: Record<string, string> = {
  ...common,
  ...announce,
  ...boot,
  ...contextMenu,
  ...data,
  ...integrity,
  ...search,
  ...sidebar,
  ...space,
  ...tabs,
  ...errors,
  ...toolbar,
  ...block,
  ...agenda,
  ...editor,
  ...pages,
  ...canvas,
  ...journal,
  ...pageBrowser,
  ...pageHeader,
  ...pageProperty,
  ...pageSource,
  ...templates,
  ...properties,
  ...references,
  ...embed,
  ...graph,
  ...palette,
  ...tags,
  ...history,
  ...sync,
  ...shortcuts,
  ...settings,
}
