/**
 * The French catalog — the whole of it, in one lazily-loaded chunk, loaded
 * the same way and for the same reasons as `src/lib/i18n/es/index.ts`.
 *
 * `vous`, infinitive buttons ("Créer une page"), French typography: `’` for
 * the apostrophe and a no-break space before `:` `;` `?` `!`. A regional
 * variant (`fr-CA`) would overlay this catalog with only the keys whose
 * wording differs.
 *
 * Complete: every namespace file mirrors its English sibling key for key,
 * and `locale-catalogs.test.ts` fails on a missing one.
 */

import { fr as frDateFns } from 'date-fns/locale/fr'

import { agenda } from '@/lib/i18n/fr/agenda'
import { announce } from '@/lib/i18n/fr/announce'
import { block } from '@/lib/i18n/fr/block'
import { boot } from '@/lib/i18n/fr/boot'
import { canvas } from '@/lib/i18n/fr/canvas'
import { common } from '@/lib/i18n/fr/common'
import { contextMenu } from '@/lib/i18n/fr/context-menu'
import { data } from '@/lib/i18n/fr/data'
import { editor } from '@/lib/i18n/fr/editor'
import { embed } from '@/lib/i18n/fr/embed'
import { errors } from '@/lib/i18n/fr/errors'
import { graph } from '@/lib/i18n/fr/graph'
import { history } from '@/lib/i18n/fr/history'
import { integrity } from '@/lib/i18n/fr/integrity'
import { journal } from '@/lib/i18n/fr/journal'
import { pageBrowser } from '@/lib/i18n/fr/page-browser'
import { pageHeader } from '@/lib/i18n/fr/page-header'
import { pageProperty } from '@/lib/i18n/fr/page-property'
import { pageSource } from '@/lib/i18n/fr/page-source'
import { pages } from '@/lib/i18n/fr/pages'
import { palette } from '@/lib/i18n/fr/palette'
import { properties } from '@/lib/i18n/fr/properties'
import { references } from '@/lib/i18n/fr/references'
import { search } from '@/lib/i18n/fr/search'
import { settings } from '@/lib/i18n/fr/settings'
import { shortcuts } from '@/lib/i18n/fr/shortcuts'
import { sidebar } from '@/lib/i18n/fr/sidebar'
import { space } from '@/lib/i18n/fr/space'
import { sync } from '@/lib/i18n/fr/sync'
import { tabs } from '@/lib/i18n/fr/tabs'
import { tags } from '@/lib/i18n/fr/tags'
import { templates } from '@/lib/i18n/fr/templates'
import { toolbar } from '@/lib/i18n/fr/toolbar'
import { registerDateLocale } from '@/lib/i18n/locales'

registerDateLocale('fr', frDateFns)

export const fr: Record<string, string> = {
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
