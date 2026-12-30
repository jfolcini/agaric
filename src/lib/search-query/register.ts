/**
 * One-shot registration of the core token kinds.
 *
 * Called from `parse()` so test harnesses (and the dev-server HMR
 * cycle) always see the canonical registry. Idempotent.
 *
 * Extends the registry with structured-metadata recognisers
 * (`state:`, `priority:`, `due:`, `scheduled:`, `edited:`, `prop:` + their `not-`
 * negations). The recognisers stay pure-functions; the chip projection
 * (`tokenSource` in `serialize.ts`) and the IPC projection
 * (`to-search-filter.ts`) extend in lock-step.
 */

import { t } from '@/lib/i18n'
import { parseEditedValue } from '@/lib/last-edited'
import { PRIORITY_LEVELS } from '@/lib/priority-levels'
import { validateGlob } from '@/lib/search-query/glob-validate'
import { isIsoDate } from '@/lib/search-query/is-iso-date'
import {
  pageRef,
  readOrdered,
  readRange,
  readsAsTyped,
  readToday,
  shiftDay,
  THIS_PAGE,
} from '@/lib/search-query/property-value'
import { registerTokenPrefix, type ValueParser } from '@/lib/search-query/registry'
import {
  BLOCK_TYPES,
  type CreatedValue,
  type DateFilterValue,
  type DateOp,
  type FilterToken,
  type NamedDateRange,
  PROP_OPERATOR,
  type PropOp,
} from '@/lib/search-query/types'
import { isTodoState } from '@/lib/task-states'
import { typedDay } from '@/lib/typed-day'

let registered = false

/**
 * Validate a `state:` / `priority:` value against the shared
 * vocabulary. An out-of-vocabulary value (`state:BOGUS`, `priority:banana`)
 * must surface as an `invalid` chip rather than a false-valid green one that
 * projects a never-matching value to the IPC wire — mirroring how `due:` /
 * `path:` reject unknown values. The `none` sentinel is accepted
 * case-insensitively for parity with the `due:` parser (and the backend, which
 * treats the `none` sentinel case-insensitively).
 *
 * Todo states and priority levels are fixed vocabularies (`isTodoState`,
 * `PRIORITY_LEVELS`).
 */
function isKnownState(value: string): boolean {
  if (value.toLowerCase() === 'none') return true
  return isTodoState(value)
}

function isKnownPriority(value: string): boolean {
  if (value.toLowerCase() === 'none') return true
  return PRIORITY_LEVELS.includes(value)
}

/**
 * Factory for the `state:` / `priority:` / `block-type:` recognisers and their
 * `not-` forms — token prefixes that share one shape: reject an
 * empty value, reject an out-of-vocabulary value, otherwise emit a
 * `{ kind, value, span }` token. Single-sourced here so the empty-value
 * contract and the `unknown <noun>` message can only be edited in one place.
 *
 * `prefix` is the full token prefix including the trailing `:` (e.g.
 * `state:`), so it reconstructs both the `source` (`${prefix}${value}`) and
 * the `<prefix> value required` copy. `noun` is the display word in the
 * unknown-value error (`state` / `priority` / `block type`).
 */
function simpleValueRecogniser<
  K extends 'state' | 'notState' | 'priority' | 'notPriority' | 'blockType' | 'notBlockType',
>(
  prefix: string,
  kind: K,
  unknownKey:
    | 'searchQuery.unknownState'
    | 'searchQuery.unknownPriority'
    | 'searchQuery.unknownBlockType',
  isKnown: (value: string) => boolean,
): ValueParser {
  return (value, span) => {
    if (value.length === 0) {
      return {
        kind: 'invalid',
        source: `${prefix}${value}`,
        error: t('searchQuery.valueRequired', { prefix }),
        span,
      }
    }
    if (!isKnown(value)) {
      return {
        kind: 'invalid',
        source: `${prefix}${value}`,
        error: t(unknownKey, { value }),
        span,
      }
    }
    return { kind, value, span }
  }
}

/**
 * Strip one surrounding `"..."` pair from a filter value.
 * The tokeniser keeps a mid-word quoted phrase as part of the word
 * (e.g. `path:"Meeting Notes/*"` reaches the recogniser as a single
 * token), so the recogniser only needs to peel the quotes. Both quotes
 * must be present; an unmatched leading `"` stays a literal.
 */
function stripSurroundingQuotes(value: string): string {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1)
  }
  return value
}

function invalid(source: string, error: string, span: [number, number]): FilterToken {
  return { kind: 'invalid', source, error, span }
}

const TAG_PREFIXES = { tag: 'tag:', under: 'under:', notTag: 'not-tag:' } as const

function parseTagToken(
  value: string,
  span: [number, number],
  kind: keyof typeof TAG_PREFIXES,
): FilterToken {
  const unquoted = stripSurroundingQuotes(value)
  const cleaned = unquoted.startsWith('#') ? stripSurroundingQuotes(unquoted.slice(1)) : unquoted
  if (cleaned.length === 0) {
    const prefix = TAG_PREFIXES[kind]
    return {
      kind: 'invalid',
      source: `${prefix}${value}`,
      error: t('searchQuery.valueRequired', { prefix }),
      span,
    }
  }
  return { kind, value: cleaned, span }
}

/** Re-recognise an existing token (`xxx:value`) without sending it back
 * through the tokeniser — used by tests and snapshot fixtures.
 */
export function ensureRegistered(): void {
  if (registered) return
  registered = true

  // tag: — bare ALU/Unicode tag name, optional leading `#`. The
  // tag-name itself preserves Unicode (the plan calls this out
  // explicitly: `tag:#日本語`, `tag:#📌` must round-trip).
  // `tag:#"my tag"` peels the quotes like path:/prop: do, so a
  // multi-word tag round-trips.
  registerTokenPrefix('tag:', (value, span) => parseTagToken(value, span, 'tag'))
  // under: — the same value as tag:, matched on what inherits the tag too
  // ("Search everything under #tag").
  registerTokenPrefix('under:', (value, span) => parseTagToken(value, span, 'under'))
  // not-tag: — excludes the blocks tag: with the same value keeps.
  registerTokenPrefix('not-tag:', (value, span) => parseTagToken(value, span, 'notTag'))

  // path: — page-name glob include. `path:"glob with spaces"`
  // strips the surrounding quotes (as prop: does), so page
  // titles containing whitespace round-trip through serialise/parse.
  registerTokenPrefix('path:', (value, span) => {
    const glob = stripSurroundingQuotes(value)
    if (glob.length === 0) {
      return {
        kind: 'invalid',
        source: `path:${value}`,
        error: t('searchQuery.valueRequired', { prefix: 'path:' }),
        span,
      } satisfies FilterToken
    }
    const err = validateGlob(glob)
    if (err) {
      return {
        kind: 'invalid',
        source: `path:${value}`,
        error: err.message,
        span,
      } satisfies FilterToken
    }
    return { kind: 'pathInclude', value: glob, span }
  })

  // not-path: — page-name glob exclude. Quoted form accepted,
  // same as path:.
  registerTokenPrefix('not-path:', (value, span) => {
    const glob = stripSurroundingQuotes(value)
    if (glob.length === 0) {
      return {
        kind: 'invalid',
        source: `not-path:${value}`,
        error: t('searchQuery.valueRequired', { prefix: 'not-path:' }),
        span,
      } satisfies FilterToken
    }
    const err = validateGlob(glob)
    if (err) {
      return {
        kind: 'invalid',
        source: `not-path:${value}`,
        error: err.message,
        span,
      } satisfies FilterToken
    }
    return { kind: 'pathExclude', value: glob, span }
  })

  // State: / not-state: / priority: / not-priority: — one shared factory
  // (see `simpleValueRecogniser`) so the empty-value contract and the
  // unknown-value error live in a single place.
  registerTokenPrefix(
    'state:',
    simpleValueRecogniser('state:', 'state', 'searchQuery.unknownState', isKnownState),
  )
  registerTokenPrefix(
    'not-state:',
    simpleValueRecogniser('not-state:', 'notState', 'searchQuery.unknownState', isKnownState),
  )
  registerTokenPrefix(
    'priority:',
    simpleValueRecogniser('priority:', 'priority', 'searchQuery.unknownPriority', isKnownPriority),
  )
  registerTokenPrefix(
    'not-priority:',
    simpleValueRecogniser(
      'not-priority:',
      'notPriority',
      'searchQuery.unknownPriority',
      isKnownPriority,
    ),
  )

  for (const [prefix, kind] of [
    ['block-type:', 'blockType'],
    ['not-block-type:', 'notBlockType'],
  ] as const) {
    registerTokenPrefix(
      prefix,
      simpleValueRecogniser(prefix, kind, 'searchQuery.unknownBlockType', (value) =>
        BLOCK_TYPES.includes(value),
      ),
    )
  }

  // A page is always in brackets, so a title with spaces needs no other quoting.
  for (const [prefix, kind] of [
    ['links-to:', 'linksTo'],
    ['linked-from:', 'linkedFrom'],
  ] as const) {
    registerTokenPrefix(prefix, (value, span) => {
      const page = value === THIS_PAGE ? '' : pageRef(value) || null
      return page !== null
        ? { kind, value: page, span }
        : invalid(`${prefix}${value}`, t('searchQuery.pageExpected', { prefix }), span)
    })
  }

  // Due: / scheduled: share the date-value parser.
  registerTokenPrefix('due:', (value, span) => parseDateToken(value, span, 'due'))
  registerTokenPrefix('scheduled:', (value, span) => parseDateToken(value, span, 'scheduled'))
  registerTokenPrefix('created:', parseCreatedToken)

  registerTokenPrefix('edited:', (value, span) => {
    const spec = parseEditedValue(value)
    if (spec) return { kind: 'edited', value: spec, raw: value, span }
    return {
      kind: 'invalid',
      source: `edited:${value}`,
      error:
        value === ''
          ? t('searchQuery.valueRequired', { prefix: 'edited:' })
          : t('searchQuery.unknownEdited', { value }),
      span,
    }
  })

  // Prop:key=value / not-prop:key=value
  registerTokenPrefix('prop:', (value, span) => parsePropToken(value, span, 'prop'))
  registerTokenPrefix('not-prop:', (value, span) => parsePropToken(value, span, 'notProp'))
}

/**
 * Parse the value portion of a `due:` / `scheduled:` token.
 *
 * Accepted shapes (mirror the plan's "Inline token" table):
 *
 * - bucket keyword: `today`, `yesterday`, `overdue`, `this-week`,
 *   `this-month`, `next-week`, `older`, `none`
 * - a day in words, `-` for a space: `tomorrow`, `fri`, `next-friday`, `15-dec`
 * - absolute date (treated as `=YYYY-MM-DD`): `2026-05-17`
 * - comparison form: `<2026-06-01`, `<=2026-06-01`, `=2026-06-01`,
 *   `>=2026-01-01`, `>2026-01-01`
 * - range, both days included: `2026-01-01..2026-01-31`
 *
 * Validation is strict: an unknown bucket keyword or an unparseable
 * date yields an `invalid` chip whose error text says what was expected.
 */
function parseDateToken(
  value: string,
  span: [number, number],
  kind: 'due' | 'scheduled',
): FilterToken {
  if (value.length === 0) {
    return {
      kind: 'invalid',
      source: `${kind}:${value}`,
      error: t('searchQuery.valueRequired', { prefix: `${kind}:` }),
      span,
    }
  }
  // The `none` sentinel is accepted case-insensitively for
  // parity with `state:NONE` / `priority:NONE` (the backend treats the
  // date `none` sentinel case-insensitively too). We normalise to the
  // canonical lowercase `none` so the chip and the wire value agree.
  // Other bucket keywords stay case-sensitive — they are a fixed,
  // lowercase vocabulary.
  if (value.toLowerCase() === 'none') {
    return {
      kind,
      raw: value,
      value: { kind: 'named', name: 'none' },
      span,
    }
  }
  // Bucket keyword?
  const known: ReadonlyArray<NamedDateRange> = [
    'today',
    'yesterday',
    'overdue',
    'this-week',
    'this-month',
    'next-week',
    'older',
    'none',
  ]
  if ((known as readonly string[]).includes(value)) {
    return {
      kind,
      raw: value,
      value: { kind: 'named', name: value as NamedDateRange },
      span,
    }
  }
  const day = readDayWord(value)
  const read: ReturnType<typeof readDays> =
    day === null ? readDays(value) : { kind: 'op', op: '=', date: day }
  return typeof read === 'string'
    ? invalid(`${kind}:${value}`, read, span)
    : { kind, raw: value, value: read, span }
}

/** The day a word such as `tomorrow`, `fri` or `next-friday` names, a `-` standing for a space. */
function readDayWord(value: string): string | null {
  const words = value.replaceAll('-', ' ')
  // `due:this-week` is a span, so `next-month` is not a day of it.
  if (!/[a-z]/i.test(words) || /^(?:this|next) (?:week|month|year)$/i.test(words)) return null
  return typedDay(words)
}

/** A date, a comparison with one, or a range of them; else why it is none. */
function readDays(value: string): Exclude<DateFilterValue, { kind: 'named' }> | string {
  // Operators longest first, so `<` does not shadow `<=`.
  const ops: ReadonlyArray<DateOp> = ['<=', '>=', '<', '>', '=']
  const op = ops.find((o) => value.startsWith(o))
  if (op !== undefined) {
    const rest = value.slice(op.length)
    return isIsoDate(rest)
      ? { kind: 'op', op, date: rest }
      : t('searchQuery.dateExpectedAfterOperator', { op, rest })
  }
  if (isIsoDate(value)) return { kind: 'op', op: '=', date: value }
  if (!value.includes('..')) return t('searchQuery.unknownDate', { value })
  const range = readRange(value)
  return range !== null && range !== 'invalid' && range.from.type === 'Date'
    ? { kind: 'range', from: range.from.value, to: String(range.to.value) }
    : t('searchQuery.rangeInvalid', { value })
}

/** The days a `created:` date keeps, from the start of the first to the start of the one after the last. */
function createdDays(read: Exclude<DateFilterValue, { kind: 'named' }>): CreatedValue {
  if (read.kind === 'range') return { after: read.from, before: shiftDay(read.to, 1) }
  const next = shiftDay(read.date, 1)
  switch (read.op) {
    case '<': {
      return { after: null, before: read.date }
    }
    case '<=': {
      return { after: null, before: next }
    }
    case '=': {
      return { after: read.date, before: next }
    }
    case '>=': {
      return { after: read.date, before: null }
    }
    case '>': {
      return { after: next, before: null }
    }
  }
}

/** `created:` takes the dates `due:` does, but none of its words. */
function parseCreatedToken(value: string, span: [number, number]): FilterToken {
  const source = `created:${value}`
  if (value === '') return invalid(source, t('searchQuery.valueRequired', { prefix: source }), span)
  const read = readDays(value)
  return typeof read === 'string'
    ? invalid(source, read, span)
    : { kind: 'created', raw: value, value: createdDays(read), span }
}

/**
 * Parse the value portion of a `prop:` / `not-prop:` token.
 *
 * Shape: `key=value`, or another comparison in place of the `=`. The
 * comparison is mandatory. An empty value after `=` (`prop:key=`) matches
 * "block has this key at all" (documented in `docs/SEARCH.md`).
 */
function parsePropToken(
  value: string,
  span: [number, number],
  kind: 'prop' | 'notProp',
): FilterToken {
  // Display prefix for this token family — computed once instead of
  // reconstructing `kind === 'prop' ? 'prop' : 'not-prop'` at every
  // error site below.
  const label = kind === 'prop' ? 'prop' : 'not-prop'
  const source = `${label}:${value}`
  if (value.length === 0) {
    return invalid(source, t('searchQuery.propKeyValueRequired', { prefix: label }), span)
  }
  const match = PROP_OPERATOR.exec(value)
  if (!match) {
    return invalid(source, t('searchQuery.propExpectedKeyEqualsValue', { prefix: label }), span)
  }
  const key = value.slice(0, match.index)
  const operator = match[0]
  const raw = value.slice(match.index + operator.length)
  if (key.length === 0) {
    return invalid(source, t('searchQuery.propKeyEmpty', { prefix: label }), span)
  }
  // `not-prop:author:(…)` for `NOT prop:author:(…)`, or `prop:author(…)` without its colon.
  if (/[()]/.test(key)) return invalid(source, t('searchQuery.propKeyParens', { key }), span)
  // `prop:key="value with spaces"`: strip the surrounding
  // quotes (shared helper; see `stripSurroundingQuotes`).
  const text = stripSurroundingQuotes(raw)
  const quoted = text !== raw && readsAsTyped(text)
  const op = operator === '=' ? undefined : (operator as PropOp)
  const error = propValueError(`${label}:${key}${operator}`, op, raw)
  if (error !== null) return invalid(source, error, span)
  return {
    kind,
    key,
    ...(op === undefined ? {} : { op }),
    value: text,
    ...(quoted ? { quoted } : {}),
    span,
  }
}

/** Why the bare `raw` cannot follow `prefix`, or `null` when it can. */
function propValueError(prefix: string, op: PropOp | undefined, raw: string): string | null {
  if (op === '~=' || op === '^=') {
    return stripSurroundingQuotes(raw) === '' ? t('searchQuery.valueRequired', { prefix }) : null
  }
  if (op !== undefined) {
    return readOrdered(raw) === null && raw !== 'today'
      ? t('searchQuery.orderedValueExpected', { op, value: raw })
      : null
  }
  // A quoted value is text, and reads as neither.
  if (readToday(raw) === null && readRange(raw) === 'invalid')
    return t('searchQuery.rangeInvalid', { value: raw })
  return pageRef(raw) === '' ? t('searchQuery.pageExpected', { prefix }) : null
}
