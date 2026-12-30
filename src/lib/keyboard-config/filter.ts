import type { TFunction } from 'i18next'

import type { ShortcutBinding } from '@/lib/keyboard-config/catalog'
import { normalizeBinding, validateBindingInput } from '@/lib/keyboard-config/parse'

const withoutSpaces = (text: string): string => text.toLowerCase().replaceAll(' ', '')

/**
 * Whether a shortcut's action, keys, category or *Customized* badge holds the typed text. The
 * keys are found in every spelling the field that sets them takes: `Ctrl+K`, `ctrl k`, `⌘K`.
 */
export function shortcutMatches(
  shortcut: Pick<ShortcutBinding, 'description' | 'keys' | 'category'> & { isCustom?: boolean },
  filter: string,
  t: TFunction,
): boolean {
  const needle = filter.trim().toLowerCase()
  // Modifiers alone are a binding on its way: a key after them has them read.
  const binding =
    validateBindingInput(needle) === 'modifierOnly'
      ? normalizeBinding(`${needle} x`).slice(0, -1)
      : normalizeBinding(needle)
  const keys = withoutSpaces(shortcut.keys)
  const texts = [t(shortcut.description), t(shortcut.category)]
  if (shortcut.isCustom) texts.push(t('keyboard.settings.customized'))
  return (
    texts.some((text) => text.toLowerCase().includes(needle)) ||
    [needle, binding].some((typed) => keys.includes(withoutSpaces(typed)))
  )
}
