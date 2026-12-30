import type { TFunction } from 'i18next'

import { t as translate } from '@/lib/i18n'
import { localKeys } from '@/lib/keyboard-config/key-names'
import { getShortcutKeys } from '@/lib/keyboard-config/storage'
import { isMac } from '@/lib/platform'

const ARROW_GLYPHS: Record<string, string> = {
  'Arrow Up': '↑',
  'Arrow Down': '↓',
  'Arrow Left': '←',
  'Arrow Right': '→',
  'Arrow keys': '↑↓←→',
}

// `Ctrl` is the catalog's mod key; `Control` is the Control key itself.
const MAC_MODIFIER_GLYPHS: Record<string, string> = {
  Ctrl: '⌘',
  Control: '⌃',
  Alt: '⌥',
  Shift: '⇧',
}

/** One alternative (`Ctrl + Shift + Arrow Up`) as this platform and the app's language write it. */
export function formatChord(chord: string, t: TFunction = translate): string {
  const mac = isMac()
  return chord
    .split(' + ')
    .map(
      (token) =>
        ARROW_GLYPHS[token] ??
        (mac ? MAC_MODIFIER_GLYPHS[token] : undefined) ??
        localKeys(token, t),
    )
    .join(mac ? '' : '+')
}

/**
 * The first keys of a shortcut as they are set now, or *No key*, for a sentence that names them;
 * `Kbd` draws them elsewhere.
 */
export function shortcutText(shortcutId: string): string {
  const chord = getShortcutKeys(shortcutId).split(' / ')[0]
  return chord ? formatChord(chord) : translate('keyboard.settings.noKey')
}

/** Keys as the field that sets them holds them: in names to type, the modifiers as a Mac's keys show them. */
export function editableKeys(keys: string, t: TFunction = translate): string {
  const shown = isMac()
    ? keys.replace(/\b(?:Ctrl|Control|Alt|Shift)\b/g, (name) => MAC_MODIFIER_GLYPHS[name] ?? name)
    : keys
  return localKeys(shown, t)
}
