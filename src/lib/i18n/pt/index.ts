/**
 * The Portuguese catalog — the whole of it, in one lazily-loaded chunk,
 * loaded the same way and for the same reasons as `src/lib/i18n/es/index.ts`.
 *
 * Written as Brazilian Portuguese, the variant most Portuguese speakers
 * read: implied `você`, sentence case, Brazilian vocabulary (arquivo, tela,
 * excluir). A device set to `pt-PT` resolves here too until a `pt-PT`
 * variant ships; that variant would overlay this catalog with only the keys
 * whose wording differs (ficheiro, ecrã, eliminar), and register the
 * `date-fns` `pt` locale for itself.
 *
 * Complete: every namespace file mirrors its English sibling key for key,
 * and `locale-catalogs.test.ts` fails on a missing one.
 */

import { ptBR as ptDateFns } from 'date-fns/locale/pt-BR'

import { registerDateLocale } from '@/lib/i18n/locales'
import { agenda } from '@/lib/i18n/pt/agenda'
import { announce } from '@/lib/i18n/pt/announce'
import { block } from '@/lib/i18n/pt/block'
import { boot } from '@/lib/i18n/pt/boot'
import { canvas } from '@/lib/i18n/pt/canvas'
import { common } from '@/lib/i18n/pt/common'
import { contextMenu } from '@/lib/i18n/pt/context-menu'
import { data } from '@/lib/i18n/pt/data'
import { editor } from '@/lib/i18n/pt/editor'
import { embed } from '@/lib/i18n/pt/embed'
import { errors } from '@/lib/i18n/pt/errors'
import { graph } from '@/lib/i18n/pt/graph'
import { history } from '@/lib/i18n/pt/history'
import { integrity } from '@/lib/i18n/pt/integrity'
import { journal } from '@/lib/i18n/pt/journal'
import { pageBrowser } from '@/lib/i18n/pt/page-browser'
import { pageHeader } from '@/lib/i18n/pt/page-header'
import { pageProperty } from '@/lib/i18n/pt/page-property'
import { pageSource } from '@/lib/i18n/pt/page-source'
import { pages } from '@/lib/i18n/pt/pages'
import { palette } from '@/lib/i18n/pt/palette'
import { properties } from '@/lib/i18n/pt/properties'
import { references } from '@/lib/i18n/pt/references'
import { search } from '@/lib/i18n/pt/search'
import { settings } from '@/lib/i18n/pt/settings'
import { shortcuts } from '@/lib/i18n/pt/shortcuts'
import { sidebar } from '@/lib/i18n/pt/sidebar'
import { space } from '@/lib/i18n/pt/space'
import { sync } from '@/lib/i18n/pt/sync'
import { tabs } from '@/lib/i18n/pt/tabs'
import { tags } from '@/lib/i18n/pt/tags'
import { templates } from '@/lib/i18n/pt/templates'
import { toolbar } from '@/lib/i18n/pt/toolbar'

registerDateLocale('pt', ptDateFns)

export const pt: Record<string, string> = {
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
