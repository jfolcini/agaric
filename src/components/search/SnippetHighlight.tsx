/**
 * SnippetHighlight — render a result's snippet with PUA
 * sentinel boundaries as React nodes (no `dangerouslySetInnerHTML`).
 *
 * The backend emits the whole text of a short block, and a window around the
 * match of a longer one, shaped like
 *
 *   "kicked off the \u{E000}alpha\u{E001} review …"
 *
 * The OPEN (U+E000) / CLOSE (U+E001) Unicode Private-Use-Area sentinels are
 * the *only* markup the parser recognises — any other character (including
 * a literal `<mark>` typed into a block, or any `<` or `&`) is rendered as
 * text, which React escapes on its own. PUA codepoints cannot occur in
 * user-typed content, so a block whose CONTENT literally contains `<mark>`
 * is rendered verbatim and is NEVER mistaken for a highlight boundary.
 * This keeps the snippet renderer free of `dangerouslySetInnerHTML`
 * and gives us a zero-XSS-surface highlighter regardless of source content.
 *
 * The parser is exported separately (`parseSnippet`) so unit tests can hit
 * it without the React chrome. The MCP search tool converts the sentinels back to
 * literal `<mark>` / `</mark>` for its agent-facing output.
 *
 * Edge cases:
 *
 * - `null` / empty snippet → returns an empty fragment (caller should
 *   render a sensible fallback such as the page title).
 * - Unpaired OPEN or CLOSE sentinel (theoretically impossible from FTS5 but
 *   defended against) → the trailing run renders as a plain text span; the
 *   parser never throws.
 * - Multiple sentinel pairs → each emits its own `<mark>` element.
 * - Source content containing literal `<mark>`, `<`, or `&` → rendered
 *   verbatim through React, which escapes the characters; never a boundary.
 */

import type React from 'react'

import { findFoldedMatch, findFoldedWords } from '@/lib/fold-for-search'
import { findWithoutMarks } from '@/lib/word-starts'

/** A parsed snippet fragment. `marked` = wrap in `<mark>`. */
export interface SnippetFragment {
  text: string
  marked: boolean
}

// PUA sentinels emitted by the backend `snippet()` call. These
// cannot occur in user content, so a literal `<mark>` is never a boundary.
const OPEN = '\u{E000}'
const CLOSE = '\u{E001}'

/**
 * Split a FTS5 `snippet()` string into alternating text / marked fragments.
 *
 * Pure function — no React, no DOM. Returns an empty array for `null` or
 * an empty string so callers can branch on `length === 0` to render a
 * fallback (e.g. the page title) without an extra null check.
 */
export function parseSnippet(snippet: string | null | undefined): SnippetFragment[] {
  if (!snippet) return []

  const fragments: SnippetFragment[] = []
  let cursor = 0

  while (cursor < snippet.length) {
    const openIdx = snippet.indexOf(OPEN, cursor)
    if (openIdx === -1) {
      // No more open tags — emit the rest as plain text.
      fragments.push({ text: snippet.slice(cursor), marked: false })
      break
    }

    // Emit the text before the open tag (may be empty).
    if (openIdx > cursor) {
      fragments.push({ text: snippet.slice(cursor, openIdx), marked: false })
    }

    const contentStart = openIdx + OPEN.length
    const closeIdx = snippet.indexOf(CLOSE, contentStart)
    if (closeIdx === -1) {
      // Unpaired OPEN sentinel — defensive fallthrough. Render the rest of
      // the string (including the dangling open sentinel itself, as text)
      // so the caller never sees a thrown exception.
      fragments.push({ text: snippet.slice(openIdx), marked: false })
      break
    }

    fragments.push({ text: snippet.slice(contentStart, closeIdx), marked: true })
    cursor = closeIdx + CLOSE.length
  }

  // Drop empty leading / trailing runs but keep empty marked runs (they
  // can legitimately exist if FTS5 marks an empty span, though it
  // shouldn't in practice).
  return fragments.filter((f, i) => {
    if (f.marked) return true
    if (f.text.length > 0) return true
    return i !== 0 && i !== fragments.length - 1
  })
}

/**
 * `text` as a snippet with `typed` marked, with or without the marks in it (`Node.js`), or each of
 * its words where they do not stand together.
 */
export function markWords(text: string, typed: string): string {
  let marked = ''
  let end = 0
  const bare = findFoldedMatch(text, typed) === null ? findWithoutMarks(text, typed) : null
  for (const { start, length } of bare ? [bare] : findFoldedWords(text, typed)) {
    marked += text.slice(end, start) + OPEN + text.slice(start, start + length) + CLOSE
    end = start + length
  }
  return marked + text.slice(end)
}

/** A Chinese, Japanese or Korean letter, and an emoji, is as wide as two others. */
export function widthOf(letters: string[]): number {
  return letters.reduce((width, letter) => width + (letter >= '\u2E80' ? 2 : 1), 0)
}

/** How many of `letters` to cut from the front for the rest to fit `room`: up to a word's start near by. */
function cutToFit(letters: string[], room: number): number {
  let from = letters.length
  while (from > 0 && widthOf(letters.slice(from - 1)) <= room) from--
  return from === 0 ? 0 : from + letters.slice(from, from + 8).indexOf(' ') + 1
}

export interface SnippetHighlightProps {
  /** The row's snippet, or `null` when the row has no content match. */
  snippet: string | null | undefined
  /** Optional className applied to the wrapping span (default: none). */
  className?: string
  /** The letters that may stand before the first mark, for a row that cuts its text to show it. */
  maxLead?: number | undefined
  /** A result list with room for a whole short block on two lines shows it all. */
  wholeWhenWide?: boolean
}

/** What a list of 44rem has room for on two lines. */
const WIDE_LEAD = 200

/**
 * Render a snippet string as alternating `<span>` / `<mark>` React nodes.
 * The marked spans carry the `.search-result-mark` class declared in
 * `src/index.css`.
 */
export function SnippetHighlight({
  snippet,
  className,
  maxLead = Infinity,
  wholeWhenWide = false,
}: SnippetHighlightProps): React.ReactElement {
  const fragments = parseSnippet(snippet)
  const [first] = fragments
  const lead = first && !first.marked && fragments.length > 1 ? Array.from(first.text) : []
  const cut = cutToFit(lead, maxLead)
  const whole = wholeWhenWide && widthOf(lead) <= WIDE_LEAD
  return (
    <span className={className}>
      {cut > 0 && whole && (
        <span className="hidden @min-[44rem]/task-list:inline">{lead.slice(0, cut).join('')}</span>
      )}
      {cut > 0 && <span className={whole ? '@min-[44rem]/task-list:hidden' : undefined}>…</span>}
      {fragments.map((fragment, idx) => {
        const key = `${idx}-${fragment.marked ? 'm' : 't'}`
        if (fragment.marked) {
          return (
            <mark key={key} className="search-result-mark">
              {fragment.text}
            </mark>
          )
        }
        return (
          <span key={key}>{idx === 0 && cut > 0 ? lead.slice(cut).join('') : fragment.text}</span>
        )
      })}
    </span>
  )
}
