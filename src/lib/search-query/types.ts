/**
 * AST types for the inline search filter syntax.
 *
 * The query string is the canonical source of truth. Every "chip" the
 * UI renders is a projection of one `FilterToken` in this AST; every
 * IPC field on `SearchFilter` is a projection of the same AST through
 * `astToSearchFilter`.
 *
 * `span` is `[startColumn, endColumn)` over the original input string,
 * measured in **code units** (`string.length`-compatible). Used by:
 *   - the chip-row tooltip ("invalid token at col 17"),
 *   - the autocomplete anchor (caret column → active filter prefix),
 *   - the test invariants (round-trip serialise must preserve text).
 *
 * The recogniser registry (see `./registry.ts`) accepts new
 * `FilterToken` kinds via the `extend` API; will append
 * `state`, `priority`, `due`, `scheduled`, `prop`, `notProp` without
 * touching the core parser. Surfaces that need to enumerate the live
 * vocabulary read it from `getRegisteredTokenKinds()` rather than
 * importing this union directly — keeps the surface in sync.
 */

import type { LastEditedSpec } from '@/lib/bindings'

/**
 * Date-filter value carried by `due:` / `scheduled:` tokens.
 *
 * Three shapes:
 *
 * - `{ kind: 'named', name: 'today' | 'overdue' | 'this-week' | ... }`
 *   — bucket keyword resolved against today's date in Rust at query
 *   time. The bucket vocabulary is locked: `today`, `yesterday`,
 *   `overdue`, `this-week`, `this-month`, `next-week`, `older`, `none`.
 * - `{ kind: 'op', op: '<' | '<=' | '=' | '>=' | '>', date: string }`
 *   — explicit comparison form, `date` is `YYYY-MM-DD`.
 * - `{ kind: 'range', from, to }` — `from..to`, both days included.
 */
export type DateFilterValue =
  | { kind: 'named'; name: NamedDateRange }
  | { kind: 'op'; op: DateOp; date: string }
  | { kind: 'range'; from: string; to: string }

export type NamedDateRange =
  | 'today'
  | 'yesterday'
  | 'overdue'
  | 'this-week'
  | 'this-month'
  | 'next-week'
  | 'older'
  | 'none'

export type DateOp = '<' | '<=' | '=' | '>=' | '>'

/** What `prop:` compares with, `=` aside: an order, `~=` (contains) and `^=` (starts with). */
export type PropOp = Exclude<DateOp, '='> | '~=' | '^='

/** The comparison in a `prop:` value, which ends the key: the first one. */
export const PROP_OPERATOR = />=|<=|~=|\^=|[=<>]/

/** The types `block-type:` takes, `blocks.block_type`'s own words. */
export const BLOCK_TYPES: readonly string[] = ['content', 'page', 'tag', 'todo']

/** `created:`'s days, `after` included and `before` not. */
export interface CreatedValue {
  after: string | null
  before: string | null
}

/**
 * Property-filter projection shape on the IPC side. Mirrors
 * the Rust `SearchPropertyFilter` struct exactly (camelCase keys after
 * specta's rename, but since the field names are `key` and `value`
 * already-lowercase, the camelCase rename is a no-op).
 */
export interface SearchPropertyFilter {
  key: string
  value: string
}

/** The words only a filter that holds a query for another block starts with. */
export const RELATION_WORDS = ['on-page', 'parent', 'below'] as const

/** What stands before the `:(` of such a filter: a word, or `prop:` and a property's key. */
export const RELATION = `(?:${RELATION_WORDS.join('|')}|links-to|linked-from|prop:[^\\s"()[\\]=<>]+)`

/** A single recognised filter token in the parsed query. */
export type FilterToken =
  // `tag:#tag` — the tag or one nested under it, attached or written inline
  | { kind: 'tag'; value: string; span: [number, number] }
  // `under:#tag` — what `tag:` finds, and what inherits the tag
  | { kind: 'under'; value: string; span: [number, number] }
  // `not-tag:#tag` — the block carries neither the tag nor one nested under it
  | { kind: 'notTag'; value: string; span: [number, number] }
  | { kind: 'pathInclude'; value: string; span: [number, number] }
  | { kind: 'pathExclude'; value: string; span: [number, number] }
  // `state:` / `not-state:`
  | { kind: 'state'; value: string; span: [number, number] }
  | { kind: 'notState'; value: string; span: [number, number] }
  // `priority:` / `not-priority:`
  | { kind: 'priority'; value: string; span: [number, number] }
  | { kind: 'notPriority'; value: string; span: [number, number] }
  // `due:` / `scheduled:`
  | { kind: 'due'; value: DateFilterValue; raw: string; span: [number, number] }
  | { kind: 'scheduled'; value: DateFilterValue; raw: string; span: [number, number] }
  // `edited:` — the window the engine runs, worked out from `raw` in the device's time zone
  | { kind: 'edited'; value: LastEditedSpec; raw: string; span: [number, number] }
  // `prop:key=value` / `not-prop:key=value`. No `op` is `=`; `quoted` marks text
  // that bare would read as a number, a date, a range or a page.
  | {
      kind: 'prop' | 'notProp'
      key: string
      op?: PropOp
      value: string
      quoted?: true
      span: [number, number]
    }
  // `created:`
  | { kind: 'created'; value: CreatedValue; raw: string; span: [number, number] }
  // `block-type:` / `not-block-type:`
  | { kind: 'blockType' | 'notBlockType'; value: string; span: [number, number] }
  // `links-to:[[page]]` / `linked-from:[[page]]` — a page's title or its chip's id, empty for `this-page`
  | { kind: 'linksTo' | 'linkedFrom'; value: string; span: [number, number] }
  // `on-page:(…)`, `prop:author:(…)` — another block passes the query between the parentheses,
  // `by` and `raw` as written; `at` is where `raw` starts
  | {
      kind: 'related'
      by: string
      raw: string
      query: SearchQueryAST
      at: number
      span: [number, number]
    }
  | { kind: 'invalid'; source: string; error: string; span: [number, number] }

/**
 * How the filters of a query holding `OR` or `NOT` combine: an AND or OR node
 * over children, a NOT over one, a leaf the filter at `index` in
 * `SearchQueryAST.filters`. NOT binds tightest and the implicit AND tighter
 * than OR, as in FTS5.
 */
export type FilterNode =
  | { kind: 'token'; index: number }
  | { kind: 'not'; child: FilterNode }
  | { kind: 'and' | 'or'; children: FilterNode[] }

/** Parsed result of a full query string. */
export interface SearchQueryAST {
  /** Recognised structured filters (one chip per entry). */
  filters: FilterToken[]
  /** Everything that wasn't a structured filter — passed verbatim to FTS5. */
  freeText: string
  /**
   * Present only when an `OR` joins filters or a `NOT` negates one: their tree, over every entry of
   * `filters`. Absent, the filters AND together.
   */
  expr?: FilterNode
}

/**
 * Stable React key for a token (kind + value + start column).
 *
 * The `span[0]` suffix disambiguates duplicate tokens — the parser only
 * invalidates duplicate `due:` / `scheduled:` / `edited:` filters, so e.g.
 * `tag:#a tag:#a` yields two tokens whose kind + value collide. Spans
 * never overlap, so the start column makes every key in one query unique.
 */
export function tokenKey(t: FilterToken): string {
  if (t.kind === 'invalid') return `invalid:${t.source}:${t.span[0]}`
  if (t.kind === 'due' || t.kind === 'scheduled' || t.kind === 'edited' || t.kind === 'created') {
    // Date values: use raw text so two distinct named buckets / ops
    // get distinct keys.
    return `${t.kind}:${t.raw}:${t.span[0]}`
  }
  if (t.kind === 'prop' || t.kind === 'notProp') {
    return `${t.kind}:${t.key}${t.op ?? '='}${t.value}:${t.span[0]}`
  }
  if (t.kind === 'related') return `${t.by}:${t.raw}:${t.span[0]}`
  return `${t.kind}:${t.value}:${t.span[0]}`
}
