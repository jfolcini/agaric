import { isMac } from '@/lib/platform'

const ARROW_GLYPHS: Record<string, string> = {
  'Arrow Up': '↑',
  'Arrow Down': '↓',
  'Arrow Left': '←',
  'Arrow Right': '→',
}

// `Ctrl` is the catalog's mod key; `Control` is the Control key itself.
const MAC_MODIFIER_GLYPHS: Record<string, string> = {
  Ctrl: '⌘',
  Control: '⌃',
  Alt: '⌥',
  Shift: '⇧',
}

/** One alternative (`Ctrl + Shift + Arrow Up`) as this platform writes it. */
export function formatChord(chord: string): string {
  const mac = isMac()
  return chord
    .split(' + ')
    .map((token) => ARROW_GLYPHS[token] ?? (mac ? MAC_MODIFIER_GLYPHS[token] : undefined) ?? token)
    .join(mac ? '' : '+')
}
