import type { TFunction } from 'i18next'

import type { ShortcutBinding } from '@/lib/keyboard-config/catalog'
import { localKeys, storedKeys } from '@/lib/keyboard-config/key-names'
import { normalizeBinding, validateBindingInput } from '@/lib/keyboard-config/parse'

const withoutSpaces = (text: string): string => text.toLowerCase().replaceAll(' ', '')

/**
 * Whether a shortcut's action, keys, category or *Customized* badge holds the typed text. The
 * keys are found as shown (`Strg+K` in German) and in every spelling the field that sets them
 * takes: `Ctrl+K`, `ctrl k`, `⌘K`. The description's key finds a word
 * other apps use, as *dedent* for Outdent.
 */
export function shortcutMatches(
  shortcut: Pick<ShortcutBinding, 'description' | 'keys' | 'category'> & { isCustom?: boolean },
  filter: string,
  t: TFunction,
): boolean {
  const needle = filter.trim().toLowerCase()
  // Modifiers alone are a binding on its way: a key after them has them read.
  const typedKeys = storedKeys(needle, t)
  const binding =
    validateBindingInput(typedKeys) === 'modifierOnly'
      ? normalizeBinding(`${typedKeys} x`).slice(0, -1)
      : normalizeBinding(typedKeys)
  // As stored, as `normalizeBinding` writes them, which has `Ctrl` for a Mac's `Control`, and as shown.
  const spellings = [
    shortcut.keys,
    normalizeBinding(shortcut.keys),
    localKeys(shortcut.keys, t),
  ].map(withoutSpaces)
  const texts = [t(shortcut.description), t(shortcut.category)]
  if (shortcut.isCustom) texts.push(t('keyboard.settings.customized'))
  const descriptionKey = shortcut.description.split('.').at(-1) ?? ''
  return (
    texts.some((text) => text.toLowerCase().includes(needle)) ||
    descriptionKey.toLowerCase().includes(withoutSpaces(needle)) ||
    [needle, binding].some((typed) => spellings.some((keys) => keys.includes(withoutSpaces(typed))))
  )
}
