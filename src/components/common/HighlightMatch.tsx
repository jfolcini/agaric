/**
 * HighlightMatch — marks a filter string within a text string, or each of its
 * words where they do not stand together.
 *
 * Extracted from PageBrowser for reuse in any search/filter context.
 * Uses Unicode-aware folding so the highlight triggers for
 * Turkish (`İstanbul` ↔ `istanbul`), German (`Straße` ↔ `strasse`),
 * and accented (`café` ↔ `cafe`) mismatches that plain
 * `.toLowerCase()` would miss.
 */

import type React from 'react'

import { findFoldedWords } from '@/lib/fold-for-search'

export function HighlightMatch({
  text,
  filterText,
}: {
  text: string
  filterText: string
}): React.ReactElement {
  if (!filterText) return <>{text}</>
  // PAGES-FOLD-MARK: use the original-span length the fold produced,
  // not `filterText.length`. When the fold changes character length
  // (e.g. ß → ss in `Straße` matched against `strasse`) the two are
  // not equal, and using `filterText.length` mis-bounds the `<mark>`.
  const parts: React.ReactNode[] = []
  let end = 0
  for (const { start, length } of findFoldedWords(text, filterText)) {
    parts.push(
      text.slice(end, start),
      <mark key={start} className="bg-highlight text-highlight-foreground rounded-sm">
        {text.slice(start, start + length)}
      </mark>,
    )
    end = start + length
  }
  return (
    <>
      {parts}
      {text.slice(end)}
    </>
  )
}
