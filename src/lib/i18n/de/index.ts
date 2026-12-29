/**
 * The German catalog — the whole of it, in one lazily-loaded chunk, loaded
 * the same way and for the same reasons as `src/lib/i18n/es/index.ts`.
 *
 * Informal `du`, infinitive buttons ("Seite erstellen"), standard German
 * vocabulary. A regional variant (`de-CH`, which writes "ss" for "ß") would
 * overlay this catalog with only the keys whose wording differs.
 *
 * Complete: every namespace file mirrors its English sibling key for key,
 * and `locale-catalogs.test.ts` fails on a missing one.
 */

import { de as deDateFns } from 'date-fns/locale/de'

import { agenda } from '@/lib/i18n/de/agenda'
import { announce } from '@/lib/i18n/de/announce'
import { block } from '@/lib/i18n/de/block'
import { boot } from '@/lib/i18n/de/boot'
import { canvas } from '@/lib/i18n/de/canvas'
import { common } from '@/lib/i18n/de/common'
import { contextMenu } from '@/lib/i18n/de/context-menu'
import { data } from '@/lib/i18n/de/data'
import { editor } from '@/lib/i18n/de/editor'
import { embed } from '@/lib/i18n/de/embed'
import { errors } from '@/lib/i18n/de/errors'
import { graph } from '@/lib/i18n/de/graph'
import { history } from '@/lib/i18n/de/history'
import { integrity } from '@/lib/i18n/de/integrity'
import { journal } from '@/lib/i18n/de/journal'
import { pageBrowser } from '@/lib/i18n/de/page-browser'
import { pageHeader } from '@/lib/i18n/de/page-header'
import { pageProperty } from '@/lib/i18n/de/page-property'
import { pageSource } from '@/lib/i18n/de/page-source'
import { pages } from '@/lib/i18n/de/pages'
import { palette } from '@/lib/i18n/de/palette'
import { properties } from '@/lib/i18n/de/properties'
import { references } from '@/lib/i18n/de/references'
import { search } from '@/lib/i18n/de/search'
import { settings } from '@/lib/i18n/de/settings'
import { shortcuts } from '@/lib/i18n/de/shortcuts'
import { sidebar } from '@/lib/i18n/de/sidebar'
import { space } from '@/lib/i18n/de/space'
import { sync } from '@/lib/i18n/de/sync'
import { tabs } from '@/lib/i18n/de/tabs'
import { tags } from '@/lib/i18n/de/tags'
import { templates } from '@/lib/i18n/de/templates'
import { toolbar } from '@/lib/i18n/de/toolbar'
import { registerDateLocale } from '@/lib/i18n/locales'

registerDateLocale('de', deDateFns)

export const de: Record<string, string> = {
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
