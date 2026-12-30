import type { TFunction } from 'i18next'

import type { ShortcutBinding } from '@/lib/keyboard-config/catalog'
import { localKeys, storedKeys } from '@/lib/keyboard-config/key-names'
import { normalizeBinding, validateBindingInput } from '@/lib/keyboard-config/parse'

const withoutSpaces = (text: string): string => text.toLowerCase().replaceAll(' ', '')

/**
 * Whether a shortcut's action, keys, category or *Customized* badge holds the typed text. The
 * keys are found as shown (`Strg+K` in German) and in every spelling the field that sets them
 * takes: `Ctrl+K`, `ctrl k`, `⌘K`. *dedent* finds Outdent,
 * as other apps call it.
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
  const texts: string[] = [t(shortcut.description), t(shortcut.category)]
  if (shortcut.description === 'keyboard.dedentBlock') texts.push('dedent block')
  if (shortcut.isCustom) texts.push(t('keyboard.settings.customized'))
  return (
    texts.some((text) => text.toLowerCase().includes(needle)) ||
    [needle, binding].some((typed) => spellings.some((keys) => keys.includes(withoutSpaces(typed))))
  )
}
