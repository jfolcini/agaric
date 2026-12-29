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
 * `fragments` with a text before the first mark that is longer than `maxLead`
 * letters cut to its last words, so a row that cuts at its edge still shows the match.
 */
function trimLead(fragments: SnippetFragment[], maxLead: number): SnippetFragment[] {
  const [lead, ...rest] = fragments
  if (!lead || lead.marked || rest.length === 0 || lead.text.length <= maxLead) return fragments
  const tail = Array.from(lead.text).slice(-maxLead).join('')
  return [{ text: `…${tail.slice(tail.indexOf(' ') + 1)}`, marked: false }, ...rest]
}

export interface SnippetHighlightProps {
  /** The row's snippet, or `null` when the row has no content match. */
  snippet: string | null | undefined
  /** Optional className applied to the wrapping span (default: none). */
  className?: string
  /** For a narrow row: the letters that may stand before the first mark. */
  maxLead?: number | undefined
}

/**
 * Render a snippet string as alternating `<span>` / `<mark>` React nodes.
 * The marked spans carry the `.search-result-mark` class declared in
 * `src/index.css`.
 */
export function SnippetHighlight({
  snippet,
  className,
  maxLead = Infinity,
}: SnippetHighlightProps): React.ReactElement {
  const fragments = trimLead(parseSnippet(snippet), maxLead)
  return (
    <span className={className}>
      {fragments.map((fragment, idx) => {
        const key = `${idx}-${fragment.marked ? 'm' : 't'}`
        if (fragment.marked) {
          return (
            <mark key={key} className="search-result-mark">
              {fragment.text}
            </mark>
          )
        }
        return <span key={key}>{fragment.text}</span>
      })}
    </span>
  )
}
