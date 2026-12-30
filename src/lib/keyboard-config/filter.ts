import type { TFunction } from 'i18next'

import type { ShortcutBinding } from '@/lib/keyboard-config/catalog'

const withoutSpaces = (text: string): string => text.toLowerCase().replaceAll(' ', '')

/**
 * Whether a shortcut's action, keys or category holds the typed text. The keys
 * are stored as `Ctrl + K` and shown as `Ctrl+K`, so both spellings find them. The
 * description's key finds a word other apps use, as *dedent* for Outdent.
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
    withoutSpaces(shortcut.keys).includes(withoutSpaces(needle))
  )
}
