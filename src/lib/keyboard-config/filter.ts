import type { TFunction } from 'i18next'

import type { ShortcutBinding } from '@/lib/keyboard-config/catalog'
import { localKeys } from '@/lib/keyboard-config/key-names'

const withoutSpaces = (text: string): string => text.toLowerCase().replaceAll(' ', '')

/**
 * Whether a shortcut's action, keys or category holds the typed text. The keys
 * are stored as `Ctrl + K` and shown as `Ctrl+K`, or `Strg+K` in German, so each
 * spelling finds them. The description's key finds a word other apps use, as
 * *dedent* for Outdent.
 */
export function shortcutMatches(
  shortcut: Pick<ShortcutBinding, 'description' | 'keys' | 'category'>,
  filter: string,
  t: TFunction,
): boolean {
  const needle = filter.trim().toLowerCase()
  return (
    [
      t(shortcut.description),
      t(shortcut.category),
      shortcut.description.split('.').at(-1) ?? '',
    ].some((text) => text.toLowerCase().includes(needle)) ||
    [shortcut.keys, localKeys(shortcut.keys, t)].some((keys) =>
      withoutSpaces(keys).includes(withoutSpaces(needle)),
    )
  )
}
