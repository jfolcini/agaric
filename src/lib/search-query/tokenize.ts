/**
 * Tokeniser for the inline search filter syntax.
 *
 * Walks the input one character at a time and emits raw lexical
 * tokens. The classifier (`classify.ts`) is responsible for mapping
 * each raw token to a `FilterToken` (or to free-text).
 *
 * Quoting / boolean operator behaviour started as a port of
 * `src-tauri/agaric-store/src/fts/search.rs::tokenize_query` (so the parser doesn't
 * Accidentally pre-process FTS5 syntax), but deliberately diverges
 * on the closing-quote rule: this tokeniser is boundary-aware (a quote
 * only closes at a token boundary) because it drives chip projection +
 * caret autocomplete, whereas the Rust `tokenize_query` closes on the
 * first `"` (it only builds the FTS5 query string). The two roles differ,
 * so the divergence is intentional — do not "re-sync" them.
 */

import { RELATION_WORDS } from '@/lib/search-query/types'

/** A raw lexical token. */
export type RawToken =
  | {
      kind: 'word'
      text: string
      span: [number, number]
      unclosedQuote?: true
      /** Where in `text` the parentheses of `on-page:(…)` end, past the last one. */
      nestedEnd?: number
    }
  | { kind: 'quoted'; text: string; span: [number, number] }

/**
 * Split `input` into whitespace-delimited words and `"…"`-quoted
 * phrases. Whitespace is dropped; everything else is preserved.
 *
 * - A `"` at a token boundary opens a quoted phrase that extends until
 *   the next `"` (verbatim, including any internal whitespace). If no
 *   closing quote is found, the open quote is treated as part of the
 *   word that follows.
 * - A `"` mid-word (e.g. `prop:key="value with spaces"`) opens a
 *   phrase that extends across whitespace until a matching `"` at a
 *   token boundary — that lets prefix-glued quoted values survive as a
 *   single word for the classifier to parse. If no matching
 *   close exists, the `"` is kept as a literal and the word ends at
 *   the next whitespace (e.g. `say"hello` still tokenises as one word).
 * - A `[[` after a `:` or `=` mid-word runs to its `]]`, spaces included.
 * - `on-page:(` (any of `RELATION_WORDS`) runs to its `)`, so the query between
 *   the parentheses is part of the word.
 *
 * - A word whose mid-word `"` found no close is flagged `unclosedQuote`:
 *   its extent depends on the text that follows it, because a later
 *   boundary `"` would turn that quote into a phrase and swallow the text
 *   in between.
 *
 * - With `parenClose` (a query holding `OR`, where `)` closes a group) a
 *   `"` followed by `)`s and then a boundary also closes, so
 *   `(tag:#a OR tag:#"my tag")` keeps its last value.
 *
 * Spans are `[startCol, endCol)` over the original input in UTF-16
 * code units (compatible with `string.length`). The quote characters
 * are INCLUDED in the span of a `quoted` token so chip projection can
 * faithfully re-insert them on serialise.
 */
export function tokenize(input: string, parenClose = false): RawToken[] {
  const tokens: RawToken[] = []
  let i = 0
  const n = input.length

  while (i < n) {
    const ch = input[i]
    if (isWhitespace(ch)) {
      i++
      continue
    }
    const start = i
    let unclosedQuote = false
    let nestedEnd: number | undefined
    if (ch === '"') {
      // Find a *closing* `"` that sits at a token boundary
      // (followed by whitespace or end-of-input). A `"` glued to more
      // text (e.g. `"a"b`) is not a clean phrase close, so we keep
      // scanning; if none qualifies, fall through to word-handling so
      // the stray quote degrades to a word instead of fragmenting the
      // rest of the query into a phantom phrase.
      const close = findCloseAtBoundary(input, i, parenClose)
      if (close !== -1) {
        tokens.push({
          kind: 'quoted',
          text: input.slice(i, close + 1),
          span: [start, close + 1],
        })
        i = close + 1
        continue
      }
      // Unmatched quote — degrade to word.
    }
    // Word: consume until whitespace. A mid-word `"` opens an
    // embedded phrase that extends through whitespace until a matching
    // `"` at a token boundary, so `prop:key="v with spaces"` survives
    // as a single word.
    while (i < n) {
      const c = input[i]
      if (isWhitespace(c)) break
      if (c === '(' && RELATION_START.test(input.slice(start, i))) {
        const close = findCloseParen(input, i)
        if (close !== -1) {
          i = close + 1
          nestedEnd = i - start
          continue
        }
      }
      // `prop:author=[[Two Words]]`: the brackets hold their spaces.
      if (c === '[' && input[i + 1] === '[' && /[:=]/.test(input[i - 1] ?? '')) {
        const close = input.indexOf(']]', i + 2)
        if (close !== -1) {
          i = close + 2
          continue
        }
      }
      if (c === '"' && i > start) {
        const close = findCloseAtBoundary(input, i, parenClose)
        if (close !== -1) {
          i = close + 1
          continue
        }
        unclosedQuote = true
      }
      i++
    }
    const text = input.slice(start, i)
    tokens.push({
      kind: 'word',
      text,
      span: [start, i],
      ...(unclosedQuote && { unclosedQuote }),
      ...(nestedEnd !== undefined && { nestedEnd }),
    })
  }
  return tokens
}

/** A word up to the `(` that holds a query, after the `(`s of the groups it opens. */
const RELATION_START = new RegExp(`^\\(*(?:${RELATION_WORDS.join('|')}):$`)

/** The `)` closing the `(` at `open`, or `-1`. One in a quoted value or in `[[…]]` closes nothing. */
function findCloseParen(input: string, open: number): number {
  let depth = 0
  for (let i = open; i < input.length; i++) {
    const c = input[i]
    if (c === '"') {
      const close = findCloseAtBoundary(input, i, true)
      if (close !== -1) i = close
    } else if (c === '[' && input[i + 1] === '[') {
      const close = input.indexOf(']]', i + 2)
      if (close !== -1) i = close + 1
    } else if (c === '(') {
      depth++
    } else if (c === ')') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

/**
 * JS `\s`, the set the free-text cleanup collapses and trims, so a
 * no-break or ideographic space splits words exactly where the cleanup
 * turns it into a plain space.
 */
export function isWhitespace(c: string | undefined): boolean {
  // `undefined` reads as "undefined", which holds no whitespace.
  return /\s/.test(String(c))
}

/**
 * Given an opening `"` at index `open`, find the index of a matching
 * close `"` that sits at a token boundary (followed by whitespace or
 * end-of-input, after any `)`s with `parenClose`). Returns `-1` if no
 * qualifying close exists.
 */
function findCloseAtBoundary(input: string, open: number, parenClose: boolean): number {
  let close = input.indexOf('"', open + 1)
  while (close !== -1) {
    let end = close + 1
    if (parenClose) while (input[end] === ')') end++
    const after = input[end]
    if (after === undefined || isWhitespace(after)) {
      return close
    }
    close = input.indexOf('"', close + 1)
  }
  return -1
}
