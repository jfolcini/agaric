import type { TFunction } from 'i18next'

import type { ShortcutBinding } from '@/lib/keyboard-config/catalog'

/** Whether a shortcut's action, keys or category holds the typed text. */
export function shortcutMatches(
  shortcut: Pick<ShortcutBinding, 'description' | 'keys' | 'category'>,
  filter: string,
  t: TFunction,
): boolean {
  const needle = filter.trim().toLowerCase()
  return [t(shortcut.description), shortcut.keys, t(shortcut.category)].some((text) =>
    text.toLowerCase().includes(needle),
  )
}
