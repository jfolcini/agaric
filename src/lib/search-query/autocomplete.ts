/**
 * Caret-anchored autocomplete detection.
 *
 * Given the current query string and the caret position (column
 * offset, 0-indexed, end-exclusive — i.e. `input.selectionStart` from
 * a textbox), return whether an autocomplete popover should be open
 * and what the user has typed so far inside the active prefix.
 *
 * Cases (mirroring the plan's "Autocomplete inside the input"
 * section):
 *   - `tag:#urg|` (caret at `|`) → `{active: 'tag', query: 'urg'}`
 *   - `tag:#|`                   → `{active: 'tag', query: ''}`
 *   - `path:Journal/|`           → `{active: 'pathInclude', query: 'Journal/'}`
 *   - `not-path:Archive/|`       → `{active: 'pathExclude', query: 'Archive/'}`
 *   - `tag:#urgent |…|` (after the space) → `null`
 *   - caret inside `"…"` quoted phrase → `null`
 *   - caret in free text → `null`
 *
 * The implementation operates on the *active token slice* (everything
 * after the last whitespace before the caret). This makes the rule
 * robust to multi-token queries — autocomplete only fires for the
 * token the user is currently editing.
 */

import { readOrdered, readsAsTyped } from '@/lib/search-query/property-value'
import { quoteValueIfNeeded } from '@/lib/search-query/serialize'
import { isWhitespace, tokenize } from '@/lib/search-query/tokenize'
import { PROP_OPERATOR } from '@/lib/search-query/types'

export type AutocompleteAnchor =
  | { active: 'tag'; query: string; anchor: number }
  | { active: 'pathInclude'; query: string; anchor: number }
  | { active: 'pathExclude'; query: string; anchor: number }
  // State: / priority: value autocomplete.
  | { active: 'state'; query: string; anchor: number }
  | { active: 'priority'; query: string; anchor: number }
  // Negated state:/priority: get distinct kinds so the anchor
  // carries the negation signal (symmetry with not-path: → pathExclude),
  // rather than collapsing into the positive 'state'/'priority' kinds.
  // The value vocabulary is shared (consumers route both to the same
  // option list), so this is purely an information-preserving change.
  | { active: 'notState'; query: string; anchor: number }
  | { active: 'notPriority'; query: string; anchor: number }
  // Due: / scheduled: bucket-keyword + ISO-date autocomplete.
  | { active: 'due'; query: string; anchor: number }
  | { active: 'scheduled'; query: string; anchor: number }
  | { active: 'edited'; query: string; anchor: number }
  // Prop:key autocomplete (before `=`); prop:key=value
  // autocomplete (after `=`).
  | { active: 'propKey'; query: string; anchor: number }
  | { active: 'propValue'; key: string; query: string; anchor: number }
  | null

/**
 * Detect the active autocomplete context for the caret.
 *
 * `caret` is the column offset (0-based, end-exclusive) — same shape
 * as `HTMLInputElement.selectionStart`. Values outside `[0,
 * input.length]` are clamped.
 *
 * `anchor` in the return is the column where the *value* portion
 * starts (i.e. just after the prefix). Callers position their popover
 * relative to that column.
 */
export function detectAutocompleteAnchor(input: string, caret: number): AutocompleteAnchor {
  const c = Math.max(0, Math.min(caret, input.length))

  // If caret is inside an unclosed quoted phrase, never auto-complete.
  if (isInsideQuote(input, c)) return null

  // Find the start of the current whitespace-delimited token.
  let start = c
  while (start > 0) {
    const ch = input[start - 1]
    if (isWhitespace(ch)) break
    start--
  }
  // A group's `(` glued to the token.
  while (start < c && input[start] === '(') start++
  const slice = input.slice(start, c)

  // under:#… and not-tag:#… complete a tag name exactly as tag:#… does.
  for (const prefix of ['under:#', 'not-tag:#']) {
    if (slice.startsWith(prefix)) {
      return { active: 'tag', query: slice.slice(prefix.length), anchor: start + prefix.length }
    }
  }
  // tag:#…
  if (slice.startsWith('tag:#')) {
    return {
      active: 'tag',
      query: slice.slice('tag:#'.length),
      anchor: start + 'tag:#'.length,
    }
  }
  // tag: alone (no leading hash) — accept and treat the value as the
  // Query. a `#` *inside* the value (e.g. `tag:foo#bar`) must NOT
  // close autocomplete: the classifier (`register.ts`) only strips a
  // *single leading* `#`, so a value like `foo#bar` is a legal tag name.
  // Mirror that here: a `!slice.includes('#')` guard would disagree with the
  // parser and kill autocomplete on an interior `#`.
  if (slice.startsWith('tag:') && slice !== 'tag:') {
    return {
      active: 'tag',
      query: slice.slice('tag:'.length),
      anchor: start + 'tag:'.length,
    }
  }
  // `slice === 'tag:#'` is already handled by the
  // `startsWith('tag:#')` arm above (which returns `query: ''`), so it
  // can never reach here. Only the bare-`tag:` case remains.
  if (slice === 'tag:') {
    return { active: 'tag', query: '', anchor: start + slice.length }
  }
  // not-path: must be checked before path: (longer prefix wins).
  if (slice.startsWith('not-path:')) {
    return {
      active: 'pathExclude',
      query: slice.slice('not-path:'.length),
      anchor: start + 'not-path:'.length,
    }
  }
  if (slice.startsWith('path:')) {
    return {
      active: 'pathInclude',
      query: slice.slice('path:'.length),
      anchor: start + 'path:'.length,
    }
  }
  // `not-prop:` must come before `prop:` (longer prefix
  // wins) and before `not-state:` / `not-priority:` (each handled
  // separately below — disjoint prefixes).
  if (slice.startsWith('not-prop:')) {
    return propAutocomplete(slice, start, 'not-prop:')
  }
  if (slice.startsWith('prop:')) {
    return propAutocomplete(slice, start, 'prop:')
  }
  // State / priority / due / scheduled value autocomplete.
  if (slice.startsWith('not-state:')) {
    return {
      active: 'notState',
      query: slice.slice('not-state:'.length),
      anchor: start + 'not-state:'.length,
    }
  }
  if (slice.startsWith('state:')) {
    return {
      active: 'state',
      query: slice.slice('state:'.length),
      anchor: start + 'state:'.length,
    }
  }
  if (slice.startsWith('not-priority:')) {
    return {
      active: 'notPriority',
      query: slice.slice('not-priority:'.length),
      anchor: start + 'not-priority:'.length,
    }
  }
  if (slice.startsWith('priority:')) {
    return {
      active: 'priority',
      query: slice.slice('priority:'.length),
      anchor: start + 'priority:'.length,
    }
  }
  if (slice.startsWith('scheduled:')) {
    return {
      active: 'scheduled',
      query: slice.slice('scheduled:'.length),
      anchor: start + 'scheduled:'.length,
    }
  }
  if (slice.startsWith('due:')) {
    return {
      active: 'due',
      query: slice.slice('due:'.length),
      anchor: start + 'due:'.length,
    }
  }
  if (slice.startsWith('edited:')) {
    return {
      active: 'edited',
      query: slice.slice('edited:'.length),
      anchor: start + 'edited:'.length,
    }
  }
  return null
}

/**
 * `prop:` / `not-prop:` two-step autocomplete.
 *
 * Before the user has typed a comparison, the popover lists known property
 * keys. After it, the popover lists known values for the
 * already-typed key. The anchor follows the section the user is
 * editing so caret-position-relative popovers don't drift on
 * key→value transition.
 */
function propAutocomplete(
  slice: string,
  start: number,
  prefix: 'prop:' | 'not-prop:',
): AutocompleteAnchor {
  const tail = slice.slice(prefix.length)
  const operator = PROP_OPERATOR.exec(tail)
  if (!operator) {
    return {
      active: 'propKey',
      query: tail,
      anchor: start + prefix.length,
    }
  }
  const valueStart = operator.index + operator[0].length
  return {
    active: 'propValue',
    key: tail.slice(0, operator.index),
    query: tail.slice(valueStart),
    anchor: start + prefix.length + valueStart,
  }
}

/**
 * Returns true if `caret` falls inside a quoted `"…"` phrase, using the
 * *same* segmentation the tokenizer (`tokenize.ts`) applies.
 *
 * This used to count `"` characters odd/even up to the caret,
 * which drifted from the tokenizer's model and gave wrong answers
 * whenever a stray/glued/unterminated quote was involved:
 *   - `"a"b" tag:#|` — the tokenizer closes the phrase at the
 *     boundary `"` (span `"a"b"`), leaving `tag:#` as its own token, so
 *     autocomplete *should* fire; an odd-count would say "inside".
 *   - `foo" bar tag:#|` — a `"` that is not at a token start is just a
 *     literal char to the tokenizer (no phrase at all), so autocomplete
 *     *should* fire; an odd-count would say "inside".
 *   - `"hello world tag:#|` — an *unterminated* quote degrades to a
 *     word (`"hello`, `world`, `tag:#` are three separate tokens), so
 *     `tag:#` is a real filter token and autocomplete *should* fire.
 *
 * Delegating to `tokenize` makes drift impossible: a caret is "inside a
 * quote" iff it lands strictly within a boundary-closed `quoted` token's
 * span. The caret right after a closing `"` (`span[1]`) is *outside*, so
 * an adjacent filter prefix (`"phrase" tag:#|`) still autocompletes.
 */
function isInsideQuote(input: string, caret: number): boolean {
  for (const tok of tokenize(input)) {
    if (tok.kind !== 'quoted') continue
    const [start, end] = tok.span
    if (caret > start && caret < end) return true
  }
  return false
}

/**
 * Column at which the whitespace/quote-delimited token containing `caret`
 * ends.
 *
 * `detectAutocompleteAnchor` derives the active token by scanning *back* to the
 * previous whitespace, but the caret may sit mid-token. To replace the whole
 * token (not just the head up to the caret), we must also know where the token
 * *ends*. We reuse the tokenizer's own segmentation so the scan is quote-aware:
 * a quoted value with internal spaces (e.g. `path:"a b/*"`) is a single token
 * and its trailing tail is consumed rather than stranded past the first space.
 *
 * Returns `caret` unchanged when the caret is already at a token boundary (or on
 * whitespace) — i.e. there is nothing after the caret to absorb, preserving the
 * caret-at-end behaviour.
 *
 * Stops before trailing `)`s: in `(tag:#a OR tag:#ur)` they close the group. A
 * value that ends in one is quoted.
 */
export function tokenEndForCaret(input: string, caret: number): number {
  for (const tok of tokenize(input, true)) {
    const [start, end] = tok.span
    if (caret < start || caret >= end) continue
    let stop = end
    while (stop > caret && input[stop - 1] === ')') stop--
    return stop
  }
  return caret
}

/**
 * The span of the word whose value starts at `at`, an anchor's column, with the operator that waits
 * for it; `null` where nothing is to be left out.
 */
export function wordAt(input: string, at: number | null): [number, number] | null {
  if (at === null || at > input.length) return null
  let start = at
  while (start > 0 && !isWhitespace(input[start - 1]) && input[start - 1] !== '(') start--
  // An older `input` may hold no filter there yet.
  if (!input.slice(start, at).includes(':')) return null
  // A group does not read with a side missing.
  if (input.slice(0, start).split('(').length > input.slice(0, start).split(')').length) return null
  const before = input.slice(0, start).replace(/(?<![^\s(])(?:(?:OR|NOT)\s+)+$/, '')
  const end = tokenEndForCaret(input, at)
  // The first side of an `OR`: nothing is left before it to choose from.
  const or = before.trim() === '' ? (/^\s+OR\s+/.exec(input.slice(end))?.[0].length ?? 0) : 0
  return [before.length, end + or]
}

/** `input` without the word `wordAt` names. */
export function withoutWordAt(input: string, at: number | null): string {
  const word = wordAt(input, at)
  return word === null ? input : input.slice(0, word[0]) + input.slice(word[1])
}

/**
 * Replace the active autocomplete slice with `replacement`.
 *
 * Returns `{nextValue, nextCaret}` — the new input string and the
 * column the caller should set the caret to. The replacement is
 * inserted in place of the token-relative value portion; a trailing
 * space is appended so the user can immediately type the next token.
 *
 * A `path:` / `not-path:` / `tag:` replacement is quoted via the
 * serialiser's shared `quoteValueIfNeeded` (whitespace, a `"`-surrounded
 * value, or a `"` that would stay unclosed), so picking a spaced glob from the path-history
 * popover yields a query that re-parses to one chip instead of
 * fragmenting at the space. Sharing the predicate keeps this door from
 * drifting against `tokenSource`. A `prop:` value is quoted too when bare it
 * would be read as a page or a range, since the list offers stored text; a
 * number or a date stays bare, as its property may hold one.
 */
export function applyAutocompleteReplacement(
  input: string,
  caret: number,
  anchor: AutocompleteAnchor,
  replacement: string,
): { nextValue: string; nextCaret: number } {
  if (anchor == null) return { nextValue: input, nextCaret: caret }
  const quoted =
    anchor.active === 'tag' ||
    anchor.active === 'pathInclude' ||
    anchor.active === 'pathExclude' ||
    anchor.active === 'propValue'
  const asText =
    anchor.active === 'propValue' && readsAsTyped(replacement) && readOrdered(replacement) === null
  const value = asText ? `"${replacement}"` : quoted ? quoteValueIfNeeded(replacement) : replacement
  const c = Math.max(0, Math.min(caret, input.length))
  const before = input.slice(0, anchor.anchor)
  // Extend the replaced region forward from the caret to the end of the
  // token so a mid-token apply (`tag:#urgent` with the caret after `#ur`)
  // replaces the whole token instead of leaving its tail (`… gent`) behind.
  const after = input.slice(tokenEndForCaret(input, c))
  const insert = value + (after.startsWith(' ') ? '' : ' ')
  return {
    nextValue: before + insert + after,
    nextCaret: before.length + insert.length,
  }
}
