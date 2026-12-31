import type { TFunction } from 'i18next'

import type { ShortcutBinding } from '@/lib/keyboard-config/catalog'
import { localKeys, storedKeys } from '@/lib/keyboard-config/key-names'
import { normalizeBinding, validateBindingInput } from '@/lib/keyboard-config/parse'

const withoutSpaces = (text: string): string => text.toLowerCase().replaceAll(' ', '')

/**
 * Tells whether a shortcut's action, keys, category or *Customized* badge holds the typed text. The
 * keys are found as shown (`Strg+K` in German) and in every spelling the field that sets them
 * takes: `Ctrl+K`, `ctrl k`, `⌘K`.
 */
export function shortcutMatcher(
  filter: string,
  t: TFunction,
): (
  shortcut: Pick<ShortcutBinding, 'description' | 'keys' | 'category'> & { isCustom?: boolean },
) => boolean {
  const needle = filter.trim().toLowerCase()
  // Modifiers alone are a binding on its way: a key after them has them read.
  const typedKeys = storedKeys(needle, t)
  const binding =
    validateBindingInput(typedKeys) === 'modifierOnly'
      ? normalizeBinding(`${typedKeys} x`).slice(0, -1)
      : normalizeBinding(typedKeys)
  const typed = [needle, binding].map(withoutSpaces)
  return ({ description, keys, category, isCustom }) => {
    // As stored, as typed on another system, with `Ctrl` for a Mac's `Control`, and as shown.
    const plain = normalizeBinding(keys).replaceAll('Control', 'Ctrl')
    const spellings = [keys, plain, localKeys(keys, t)].map(withoutSpaces)
    const texts = [t(description), t(category)]
    if (isCustom) texts.push(t('keyboard.settings.customized'))
    return (
      texts.some((text) => text.toLowerCase().includes(needle)) ||
      typed.some((part) => spellings.some((spelling) => spelling.includes(part)))
    )
  }
}
