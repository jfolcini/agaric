import { foldForSearch } from '@/lib/fold-for-search'

function wordsOf(text: string): string[] {
  return foldForSearch(text)
    .split(/[^\p{L}\p{N}\p{M}]/u)
    .filter((word) => word !== '')
}

/** How many letters and digits `text` has, which is what `wordsBegin` compares: one for "c++". */
export function letterCount(text: string): number {
  return wordsOf(text).join('').length
}

/**
 * Whether every word of `typed` begins a word of `text`. Beginnings only, or
 * German "hell" would find "Schnellerfassung". Nothing typed finds nothing.
 */
export function wordsBegin(typed: string, text: string): boolean {
  const parts = wordsOf(typed)
  const words = wordsOf(text)
  return parts.length > 0 && parts.every((part) => words.some((word) => word.startsWith(part)))
}

/** `text` as `nodejs` names `Node.js` and `whats next` names `What's next`: no marks, no accents. A vowel sign of Hindi stays. */
export function withoutMarks(text: string): string {
  return foldForSearch(text).replaceAll(/[^\p{L}\p{N}\p{M}\s]/gu, '')
}

/** The marks of a shorter text can be all it says: "c" is not "c++". */
const MIN_LETTERS = 3

/**
 * Whether `text` holds `typed` once neither has any marks. Not for digits alone, whose marks are
 * what they say: "5.12" is in no "2025-12-01".
 */
export function holdsWithoutMarks(text: string, typed: string): boolean {
  const bare = withoutMarks(typed)
  return (
    /\p{L}/u.test(bare) && letterCount(bare) >= MIN_LETTERS && withoutMarks(text).includes(bare)
  )
}
