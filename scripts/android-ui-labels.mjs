// The English UI strings the on-device Android scripts find controls by, read
// from the app's catalog so a reworded value cannot leave a stale copy in a
// script. Node strips the catalog's types on import.

import { agenda } from '../src/lib/i18n/agenda.ts'
import { block } from '../src/lib/i18n/block.ts'
import { boot } from '../src/lib/i18n/boot.ts'
import { common } from '../src/lib/i18n/common.ts'
import { data } from '../src/lib/i18n/data.ts'
import { journal } from '../src/lib/i18n/journal.ts'
import { pageHeader } from '../src/lib/i18n/page-header.ts'
import { search } from '../src/lib/i18n/search.ts'
import { settings } from '../src/lib/i18n/settings.ts'
import { sidebar } from '../src/lib/i18n/sidebar.ts'

const catalog = {
  ...agenda,
  ...block,
  ...boot,
  ...common,
  ...data,
  ...journal,
  ...pageHeader,
  ...search,
  ...settings,
  ...sidebar,
}

/** The English value of `key`; throws on a missing key. */
export function english(key) {
  const value = catalog[key]
  if (value === undefined) {
    throw new Error(`android-ui-labels: no key '${key}' in the src/lib/i18n files imported above`)
  }
  return value
}
