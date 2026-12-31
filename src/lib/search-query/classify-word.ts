/**
 * The pieces of classification both readings of a query share: the flat one
 * (`classify.ts`) and the OR grammar (`or-query.ts`). Kept apart from both so
 * neither imports the other's module.
 */

import { t } from '@/lib/i18n'
import { isSlipOfAKey, looksLikeUnknownPrefix, recognise } from '@/lib/search-query/registry'
import { type RawToken, tokenize } from '@/lib/search-query/tokenize'
import {
  type FilterToken,
  RELATION,
  RELATION_WORDS,
  type SearchQueryAST,
} from '@/lib/search-query/types'

/** Whether `tok` is the word `OR`, in any case. A quoted token's text keeps its quotes. */
export function isOrWord(tok: RawToken): boolean {
  return tok.text.toUpperCase() === 'OR'
}

/** `on-page:(…)`: the query between its parentheses, read as a query of its own. */
function relatedToken(
  { text, span, nestedEnd }: Extract<RawToken, { kind: 'word' }>,
  by: string,
  parse: ParseQuery,
): FilterToken {
  const invalid = (error: string): FilterToken => ({ kind: 'invalid', source: text, error, span })
  if (nestedEnd !== text.length) return invalid(t('searchQuery.relatedNeedsQuery', { word: by }))
  const at = span[0] + by.length + 2
  const raw = text.slice(by.length + 2, -1)
  const query = parse(raw)
  if (query.freeText !== '') {
    return invalid(t('searchQuery.wordsInRelated', { words: query.freeText, word: by }))
  }
  if (query.filters.length === 0) return invalid(t('searchQuery.relatedNeedsQuery', { word: by }))
  return { kind: 'related', by, raw, query, at, span }
}

const RELATION_START = new RegExp(`^(${RELATION}):\\(`)

/** Reads the query inside `on-page:(…)`; handed in, for `parse` is built on this module. */
export type ParseQuery = (input: string) => SearchQueryAST

/** The filter a word is, or `null` for a word of free text. */
export function classifyWord(
  tok: Extract<RawToken, { kind: 'word' }>,
  parse: ParseQuery,
): FilterToken | null {
  // A word whose `"` never closed is free text, never a chip: serialise
  // moves free text after the chips, where a boundary `"` would close
  // the chip's quote and swallow everything in between.
  if (tok.unclosedQuote) return null
  const by =
    RELATION_START.exec(tok.text)?.[1] ??
    RELATION_WORDS.find((word) => tok.text.startsWith(`${word}:`))
  if (by) return relatedToken(tok, by, parse)
  const matched = recognise(tok.text, tok.span)
  if (matched) return matched
  // Bare `#tag` alias: the `tag:` recogniser, so `#"my tag"` peels its
  // quotes exactly as `tag:#"my tag"` does and serialises back to it.
  // A `#` word is never an unknown `key:`, so one that is no tag is free text.
  if (tok.text.startsWith('#') && tok.text.length > 1) return recognise(`tag:${tok.text}`, tok.span)
  // `stat:todo` is a filter mistyped; `Re:` and `localhost:3000` are text.
  const unk = looksLikeUnknownPrefix(tok.text)
  if (unk && tok.text.length > unk.key.length + 1 && isSlipOfAKey(unk.key)) {
    return { kind: 'invalid', source: tok.text, error: unknownKeyError(unk.key), span: tok.span }
  }
  return null
}

const unknownKeyError = (key: string): string => `unknown filter key '${key}:'`

/**
 * The words of `input` with a key no filter has that `ast` reads as text. A query block names them:
 * its text is written as a query, not pasted from a note.
 */
export function unknownKeyWords(
  input: string,
  { filters }: SearchQueryAST,
): { source: string; error: string; span: [number, number] }[] {
  const tokens = tokenize(input, true)
  // Only an `OR`, or a `NOT` before them, makes parentheses a group; elsewhere they are text.
  const or = tokens.some(isOrWord)
  let depth = 0
  return tokens.flatMap((tok, i) => {
    const inner = tok.text.replace(/^\(+/, '')
    const bare = inner.replace(/\)+$/, '')
    const opened = tok.text.length - inner.length
    const negated = opened > 0 && tokens[i - 1]?.text.toUpperCase() === 'NOT'
    const grouped = or || negated || depth > 0
    if (grouped) depth += opened - (inner.length - bare.length)
    const word = grouped ? bare : tok.text
    const unk = tok.kind === 'word' && !tok.unclosedQuote ? looksLikeUnknownPrefix(word) : null
    const [start, end] = tok.span
    if (!unk || filters.some(({ span }) => span[0] < end && start < span[1])) return []
    const span: [number, number] = [tok.text.indexOf(word) + start, end]
    return [{ source: word, error: unknownKeyError(unk.key), span }]
  })
}

/**
 * Only the LAST due:/scheduled:/edited: token of the filters at `indices` (one AND
 * run) applies (see astToFilterProjection's "last wins"). Flag the earlier,
 * shadowed tokens as invalid so the rendered chips agree with the
 * effective query instead of showing filters that silently don't apply.
 */
export function flagShadowedDates(
  filters: FilterToken[],
  input: string,
  indices: Iterable<number>,
): void {
  // A run lists its indices in source order, as `filters` is.
  const inRun = new Set(indices)
  const run = [...filters.entries()].filter(([i]) => inRun.has(i))
  for (const kind of ['due', 'scheduled', 'edited'] as const) {
    for (const [i, f] of run.filter(([, token]) => token.kind === kind).slice(0, -1)) {
      filters[i] = {
        kind: 'invalid',
        source: input.slice(f.span[0], f.span[1]),
        error: `shadowed by a later ${kind}: — only the last ${kind}: filter applies`,
        span: f.span,
      }
    }
  }
}

/**
 * The backend widens every tag of a flat query at once
 * (`tags_match_inline_and_inherited`), so beside an `under:` a `tag:` chip
 * would silently match inherited tags too. Flag it instead.
 */
export function flagTagBesideUnder(filters: FilterToken[], input: string): void {
  if (!filters.some((f) => f.kind === 'under')) return
  filters.forEach((f, i) => {
    if (f.kind !== 'tag') return
    filters[i] = {
      kind: 'invalid',
      source: input.slice(f.span[0], f.span[1]),
      error: t('searchQuery.tagBesideUnder'),
      span: f.span,
    }
  })
}

/**
 * Reconstruct the free-text by removing the consumed (filter) spans from
 * `input`, then collapsing runs of whitespace — but ONLY outside quoted
 * phrases.
 *
 * Whitespace inside a `"…"` quoted span is preserved verbatim
 * because a quoted phrase is meant to match exactly; a global
 * `.replace(/\s+/g, ' ')` would silently rewrite the phrase.
 */
export function buildFreeText(
  input: string,
  consumed: Array<[number, number]>,
  quoted: Array<[number, number]>,
): string {
  // Negated so a span that is no number pair covers everything, which a mutant then shows.
  const within = (spans: Array<[number, number]>, i: number) =>
    spans.some(([s, e]) => !(i < s || i >= e))
  // Consumed characters are dropped before whitespace collapses, so the spaces on
  // either side of a removed filter become one.
  // A quoted span ends in its `"`, so a space ending `out` is always a collapsed run's.
  let out = ''
  // UTF-16 units, as spans count them.
  for (const [i, ch] of input.split('').entries()) {
    if (within(consumed, i)) continue
    if (!/\s/.test(ch) || within(quoted, i)) out += ch
    else if (!out.endsWith(' ')) out += ' '
  }

  return out.trim()
}
