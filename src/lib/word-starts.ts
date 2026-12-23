import { foldForSearch } from '@/lib/fold-for-search'

function wordsOf(text: string): string[] {
  return foldForSearch(text)
    .split(/[^\p{L}\p{N}\p{M}]+/u)
    .filter((word) => word !== '')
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
