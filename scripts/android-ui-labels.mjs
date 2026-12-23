// The English UI strings the on-device Android scripts find controls by, read
// from the app's catalog so a reworded value cannot leave a stale copy in a
// script. Node strips the catalog's types on import.

import { common } from '../src/lib/i18n/common.ts'
import { pages } from '../src/lib/i18n/pages.ts'
import { settings } from '../src/lib/i18n/settings.ts'

const catalog = { ...common, ...pages, ...settings }

/** The English value of `key`; throws on a missing key. */
export function english(key) {
  const value = catalog[key]
  if (value === undefined) {
    throw new Error(
      `android-ui-labels: no key '${key}' in the common, pages or settings catalog of src/lib/i18n`,
    )
  }
  return value
}
