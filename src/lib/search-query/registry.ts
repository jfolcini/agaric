/**
 * Token recogniser registry.
 *
 * A recogniser is a pure function `(rawValue: string, valueSpan) ->
 * FilterToken`. The parser splits the input into whitespace-delimited
 * raw tokens and asks each registered prefix recogniser whether the
 * token belongs to it. The first matching prefix wins. A token with a key
 * that is a slip of a registered one (`stat:todo`) is surfaced as `invalid`;
 * any other `word:text` is free text.
 *
 * Will register new prefixes (`state:`, `priority:`, `due:`,
 * `scheduled:`, `prop:`, `not-prop:`) here without touching
 * `tokenize.ts` or `classify.ts`.
 */

import { type FilterToken, RELATION_WORDS } from '@/lib/search-query/types'

/**
 * Parse a token's `value` portion into a concrete `FilterToken`.
 *
 * `value` is the raw text *after* the prefix has been stripped (e.g.
 * for the registration `prefix='tag:'` and input `'tag:#urgent'`,
 * `value` is `'#urgent'`). `span` is the absolute `[start, end)` span
 * of the **whole** token (prefix included) in the original input.
 */
export type ValueParser = (value: string, span: [number, number]) => FilterToken

interface Registration {
  prefix: string
  parse: ValueParser
}

const registrations: Registration[] = []

/**
 * Register a token prefix. Prefixes are matched longest-first at parse
 * time so `not-path:` wins over a hypothetical `not-`.
 */
export function registerTokenPrefix(prefix: string, parse: ValueParser): void {
  if (!prefix.endsWith(':')) {
    throw new Error(`token prefix must end with ':'; got '${prefix}'`)
  }
  if (registrations.some((r) => r.prefix === prefix)) {
    // Idempotent registration so HMR / test re-imports don't double-add.
    return
  }
  registrations.push({ prefix, parse })
  registrations.sort((a, b) => b.prefix.length - a.prefix.length)
}

/**
 * Try to match a raw token against the registered prefixes.
 *
 * `raw` is the whole token text (e.g. `'tag:#urgent'`). `span` is the
 * absolute `[start, end)` of `raw` in the original input.
 *
 * Returns the produced `FilterToken` (concrete or invalid) on a prefix
 * hit; returns `null` if the token doesn't look like any registered
 * prefix.
 */
export function recognise(raw: string, span: [number, number]): FilterToken | null {
  for (const r of registrations) {
    if (raw.startsWith(r.prefix)) {
      const value = raw.slice(r.prefix.length)
      return r.parse(value, span)
    }
  }
  return null
}

/**
 * Detect a token that *looks* like a prefix call (`foo:bar`) but isn't
 * registered. A query block names it as an unknown key, the search box
 * only when {@link isSlipOfAKey} says so.
 *
 * A bare `:` not preceded by a recognised identifier is treated as
 * ordinary free-text (e.g. URLs, time literals).
 */
export function looksLikeUnknownPrefix(raw: string): { key: string } | null {
  // Identifier: ASCII letters / digits / `-`. Real prefixes never
  // contain spaces. A leading `not-` is allowed (already a real
  // convention here: `not-path:`).
  const m = /^([a-zA-Z][a-zA-Z0-9-]*):/.exec(raw)
  if (!m?.[1]) return null
  // A pasted URL (`http://…`, `https://…`, `file://…`) matches
  // the `key:` shape but is not a filter — the `:` is immediately
  // followed by `//`. Treat it as ordinary free-text instead of an
  // invalid chip so the URL isn't silently stripped from the query.
  if (raw.slice(m[0].length).startsWith('//')) return null
  return { key: m[1] }
}

/** Letters to type, leave out, change or swap to get from `a` to `b`. */
function slipsBetween(a: string, b: string): number {
  const rows = [Array.from({ length: b.length + 1 }, (_, j) => j)]
  const at = (i: number, j: number): number => rows[i]?.[j] ?? Infinity
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    rows.push(row)
    for (let j = 1; j <= b.length; j++) {
      const swapped = a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]
      row.push(
        Math.min(
          at(i - 1, j) + 1,
          at(i, j - 1) + 1,
          at(i - 1, j - 1) + (a[i - 1] === b[j - 1] ? 0 : 1),
          swapped ? at(i - 2, j - 2) + 1 : Infinity,
        ),
      )
    }
  }
  return at(a.length, b.length)
}

/** Whether `key` is a filter's key mistyped: one letter off, or two in a key of five or more. */
export function isSlipOfAKey(key: string): boolean {
  if (key.length < 3) return false
  const slips = key.length < 5 ? 1 : 2
  return [...registrations.map((r) => r.prefix.slice(0, -1)), ...RELATION_WORDS].some(
    (known) => slipsBetween(key.toLowerCase(), known) <= slips,
  )
}
