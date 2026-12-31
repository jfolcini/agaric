/**
 * The other way round from `match.ts`: a key press as the binding it would be,
 * for the fields of Settings › Keyboard, which take a shortcut by pressing it.
 */

import { isMatchableKeyToken } from '@/lib/keyboard-config/keys'
import { type ChordEvent, chordKey, isSymbolKey } from '@/lib/keyboard-config/match'
import { formatParsedChord } from '@/lib/keyboard-config/parse'
import { isMac } from '@/lib/platform'

/** Select all, copy, paste, cut and undo go on working in the field. */
const FIELD_KEYS = /^[acvxz]$/i

/**
 * The binding a key press names (`Ctrl + Shift + K`), or `null` when the press is typing in the
 * field: a key without Ctrl, Alt or Command that is not an F-key, the field's own `Ctrl+C` and
 * the like, a character AltGr types, or a key no binding can name.
 */
export function pressedBinding(
  e: ChordEvent & Pick<KeyboardEvent, 'getModifierState'>,
): string | null {
  // The Windows key is the system's; a binding has no name for it.
  if (e.metaKey && !isMac()) return null
  const ctrl = e.ctrlKey || e.metaKey
  const key = chordKey(e)
  if (!isMatchableKeyToken(key)) return null
  if (!ctrl && !e.altKey && !/^F\d+$/.test(key)) return null
  if (ctrl && !e.altKey && !e.shiftKey && FIELD_KEYS.test(key)) return null
  // Windows sends AltGr as Ctrl+Alt.
  if (e.getModifierState('AltGraph') && key.length === 1) return null
  return formatParsedChord({
    ctrl,
    ...(isMac() && e.ctrlKey && !e.metaKey && { control: true }),
    alt: e.altKey,
    // The Shift that types a `+` or a `?` is not part of the chord: another layout needs none.
    shift: e.shiftKey && !isSymbolKey(key),
    key: key === ' ' ? 'Space' : key.replace(/^(Arrow|Page)/, '$1 '),
  })
}
