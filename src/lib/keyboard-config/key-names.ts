/**
 * The names of keys in the app's language: `Shift` is `Umschalt` on a German keyboard. The catalog,
 * the stored bindings and the matcher keep the English ones.
 */

import type { TFunction } from 'i18next'

/** The catalog key of each key whose name a language can change, by its name in a binding. */
const KEY_NAMES: Readonly<Record<string, string>> = {
  Ctrl: 'keyName.ctrl',
  Shift: 'keyName.shift',
  Enter: 'keyName.enter',
  Escape: 'keyName.escape',
  Esc: 'keyName.esc',
  Space: 'keyName.space',
  Backspace: 'keyName.backspace',
  Delete: 'keyName.delete',
  Insert: 'keyName.insert',
  Home: 'keyName.home',
  End: 'keyName.end',
  'Page Up': 'keyName.pageUp',
  'Page Down': 'keyName.pageDown',
  'Arrow Up': 'keyName.arrowUp',
  'Arrow Down': 'keyName.arrowDown',
  'Arrow Left': 'keyName.arrowLeft',
  'Arrow Right': 'keyName.arrowRight',
  Click: 'keyName.click',
}

/** `keys` with each key's name as `rename` gives it, the ` + ` and ` / ` between them as they are. */
const renameKeys = (keys: string, rename: (name: string) => string): string =>
  keys.replace(/[^\s+/](?:[^+/]*[^\s+/])?/g, rename)

/** A binding, or one key of it, in the app's language; an accelerator's `PageUp` is `Page Up`. */
export function localKeys(keys: string, t: TFunction): string {
  return renameKeys(keys, (name) => {
    const key = KEY_NAMES[name] ?? KEY_NAMES[name.replace(/(?<=[a-z])(?=[A-Z])/, ' ')]
    return key === undefined ? name : t(key)
  })
}

/** A binding typed in the app's language, in the names a binding is stored in; those are taken too. */
export function storedKeys(typed: string, t: TFunction): string {
  return renameKeys(typed, (name) => {
    const is = (key: string): boolean => t(key).toLowerCase() === name.toLowerCase()
    return Object.entries(KEY_NAMES).find(([, key]) => is(key))?.[0] ?? name
  })
}
