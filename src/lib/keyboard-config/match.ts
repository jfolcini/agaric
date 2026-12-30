/**
 * Keyboard event ↔ binding matcher. Normalises arrow glyphs,
 * Space, and Shift-produced punctuation so a `KeyboardEvent` matches the
 * binding string regardless of the layout quirks the user is typing on.
 */

// `normalizeKey` lives in `keys.ts` so `validateBindingInput` can
// derive its accepted-token set from the SAME canonicalisation the matcher
// compares with, instead of guessing at it.
import { isTabKey, normalizeKey } from '@/lib/keyboard-config/keys'
import { parseChord } from '@/lib/keyboard-config/parse'
import { getShortcutKeys } from '@/lib/keyboard-config/storage'

/** What a chord is read from. `code` is absent only in hand-built events. */
export type ChordEvent = Pick<
  KeyboardEvent,
  'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'key'
> & {
  code?: string
}

/**
 * True for a symbol the app binds that Shift types on some layout: `+` and `?` on US ANSI, `=` on
 * a German one, `.` on a French one, `,` on a Russian one. The matcher treats Shift as don't-care
 * for these, so `graphZoomIn = '+'` fires however the layout types a `+`.
 *
 * Deliberately narrow: other symbols (`[`, `;`, `'`, …) keep the strict Shift comparison, as a
 * user rebinding to one expects.
 */
export function isSymbolKey(canonical: string): boolean {
  return /^[+?@=.,]$/.test(canonical)
}

/**
 * Parse a shortcut binding string and check if a KeyboardEvent matches it.
 * Handles Ctrl/Cmd + Shift + single key combinations.
 *
 * Supports ` / ` separated alternatives — e.g. `+ / =` matches either `+` or `=`.
 * Arrow-key glyphs (`←`, `→`, `↑`, `↓`) in the binding match the corresponding
 * `ArrowLeft`/`ArrowRight`/`ArrowUp`/`ArrowDown` `KeyboardEvent.key` values.
 * For punctuation symbols that normally require Shift on a US layout (e.g. `+`,
 * `?`, `@`) the Shift requirement is relaxed so the event matches regardless of
 * the event's shiftKey state — users can rebind without knowing the physical
 * modifier combo their layout uses.
 */
export function matchesShortcutBinding(e: ChordEvent, shortcutId: string): boolean {
  return matchesKeys(e, getShortcutKeys(shortcutId))
}

/** `matchesShortcutBinding` for keys that are not in the catalog. */
export function matchesKeys(e: ChordEvent, keys: string): boolean {
  return keys.split(' / ').some((alt) => matchesSingleBinding(e, alt))
}

/** A block type with a key of its own, as `TURN_INTO_BLOCK` names it. */
export type TurnIntoChord =
  | 'paragraph'
  | `h${1 | 2 | 3 | 4 | 5 | 6}`
  | 'bullet-list'
  | 'numbered-list'

/** The block type whose key `e` is, or null. */
export function turnIntoChord(e: ChordEvent): TurnIntoChord | null {
  for (const level of [1, 2, 3, 4, 5, 6] as const) {
    if (matchesShortcutBinding(e, `heading${level}`)) return `h${level}`
  }
  if (matchesShortcutBinding(e, 'plainText')) return 'paragraph'
  if (matchesShortcutBinding(e, 'bulletList')) return 'bullet-list'
  return matchesShortcutBinding(e, 'numberedList') ? 'numbered-list' : null
}

function matchesSingleBinding(e: ChordEvent, binding: string): boolean {
  // Parse with the SAME tokenizer the Settings validator and
  // `setCustomShortcut` normalisation use (`parseChord`), so every format
  // the UI accepts (`Ctrl+E`, `Cmd + K`, `Mod + K`, legacy unspaced
  // overrides saved before normalisation existed) is honoured here.
  // `parseChord` only treats `+`/`-`/whitespace as separators after a known
  // modifier name, so bindings whose KEY is literally `+` (e.g. `+` alone
  // or `Ctrl + +`) still round-trip correctly.
  const parsed = parseChord(binding)
  if (!parsed) return false
  const normalizedKey = normalizeKey(parsed.key)
  // The key as typed too: a binding may be set in the layout's own letters (`Ctrl + К`).
  const matchKey = [chordKey(e), e.key].some((key) => normalizeKey(key) === normalizedKey)
  const symbolKey = isSymbolKey(normalizedKey)
  // A French keyboard types its digits with Shift.
  const bareDigit = !parsed.ctrl && !parsed.alt && /^\d$/.test(normalizedKey)
  // Relax shift check for symbol punctuation keys — on many layouts
  // the same physical key produces different glyphs with/without shift
  // (US: `Shift+=` → `+`; `Shift+/` → `?`). Ignoring shift for symbols
  // makes these shortcuts work regardless of how the user types them.
  const matchShift = parsed.shift ? e.shiftKey : symbolKey || bareDigit || !e.shiftKey
  // AltGr layout shift. On Windows, AltGr presents as Ctrl+Alt
  // pressed together; on several non-US layouts a symbol like `?` is only
  // reachable via AltGr (so the event arrives with `ctrlKey && altKey`).
  // For an unmodified symbol binding (`?`) that pair is the layout's way of
  // PRODUCING the glyph, not a chord, so we must not let the strict
  // ctrl/alt comparison reject it. Treat a simultaneous Ctrl+Alt as a
  // layout shift (don't-care) ONLY for symbol-key bindings that require
  // neither Ctrl nor Alt — a real `Ctrl + ?` / `Alt + ?` binding still
  // matches strictly, and non-symbol chords are unaffected.
  const altGrLayoutShift = symbolKey && !parsed.ctrl && !parsed.alt && e.ctrlKey && e.altKey
  const matchCtrl = altGrLayoutShift ? true : (e.ctrlKey || e.metaKey) === parsed.ctrl
  const matchAlt = altGrLayoutShift ? true : e.altKey === parsed.alt
  return matchCtrl && matchShift && matchAlt && matchKey
}

/** What a letter key types in another script than Latin: Russian `л`, Greek `κ`, Arabic `لا`. */
const OTHER_SCRIPT = /^(?:(?!\p{Script=Latin}|\p{Script=Common})[\p{L}\p{M}])+$/u

/**
 * What the digit row of a French or Czech keyboard types without a modifier. Not the Belgian `§`,
 * which AltGr types on the digit row of a Portuguese one.
 */
const DIGIT_ROW_SYMBOL = /^(?:(?=\p{Script=Latin})\p{L}|[-+&"'(_!])$/u

/**
 * The key a chord names, which is the one typed, but for a layout that cannot type it:
 *
 * - A letter of another script is the letter that key has on a US keyboard (`л` is `k`).
 * - macOS's Option turns `Option+1` into `¡` and `Option+T` into `†`, so with Alt a key that is
 *   not ASCII is its digit or letter. Not with Ctrl too, which on Windows is AltGr typing a
 *   character (`²` is AltGr+2 on a German layout).
 * - With Ctrl a key of the digit row is its digit: a French one types `&`, `é`, `"` … without Shift,
 *   and Shift types another symbol on each layout. The French `-` stays zoom out, as a Czech or
 *   Swiss `+` stays zoom in. With Ctrl and Alt only what the row types without AltGr is.
 */
export function chordKey(e: ChordEvent): string {
  if (isTabKey(e)) return 'Tab'
  const option = e.altKey && !e.ctrlKey
  const letter = /^Key([A-Z])$/.exec(e.code ?? '')?.[1]
  if (letter !== undefined) {
    const isOther = OTHER_SCRIPT.test(e.key) || (option && !/^[ -~]$/.test(e.key))
    if (!isOther) return e.key
    return e.shiftKey ? letter : letter.toLowerCase()
  }
  const digit = /^Digit(\d)$/.exec(e.code ?? '')?.[1]
  if (digit === undefined) return e.key
  const ctrl = (e.ctrlKey || e.metaKey) && !e.altKey
  const isDigit =
    option ||
    (ctrl && !/^[+=-]$/.test(e.key)) ||
    (e.ctrlKey && e.altKey && DIGIT_ROW_SYMBOL.test(e.key))
  return isDigit ? digit : e.key
}

/**
 * Gives `e` the `keyCode` of the key its chord names, by which ProseMirror's keymap finds Ctrl+B on
 * a Russian layout and Ctrl+Shift+2 on a German one: WebKitGTK sends 0 or the symbol's own. 229
 * marks an input method and stays, as does Tab's, by which Shift+Tab is known there.
 */
export function fillKeyCode(e: KeyboardEvent): void {
  const key = chordKey(e)
  // oxlint-disable-next-line typescript/no-deprecated -- the field ProseMirror's keymap reads
  if (key !== e.key && key !== 'Tab' && e.keyCode !== 229) {
    Object.defineProperty(e, 'keyCode', { value: key.toUpperCase().charCodeAt(0) })
  }
}

/** True when a keystroke on `target` is typing into an input, textarea or contenteditable. */
export function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el) return false
  return el.isContentEditable || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA'
}
