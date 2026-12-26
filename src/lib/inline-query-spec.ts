/**
 * Structured payload for inline `{{query …}}` blocks.
 *
 * A legacy inline query block stores a flat text grammar after the
 * `{{query ` marker (`tag:work`, `property:k=v`, `type:backlinks target:…`),
 * parsed by `parseQueryExpression` and executed via the legacy per-type IPCs.
 * That grammar cannot express OR / NOT / nested groups / date ranges, which the
 * rich `run_advanced_query` engine (via `FilterExpr`) already supports.
 *
 * This module defines a VERSIONED structured payload so a block authored by the
 * nested builder can carry an arbitrary `FilterExpr`. The payload is the inner
 * text of `{{query <payload>}}`:
 *
 *   v2:<base64url(JSON)>
 *
 * `JSON` is an {@link InlineQuerySpec}. Two design constraints:
 *   1. **Markdown-safe.** The block content round-trips through the markdown
 *      serializer, which escapes `\ * ` ~ = [ ] #`. base64url (`A–Z a–z 0–9 - _`,
 *      no `+` `/` `=` padding) contains none of those, so the payload survives
 *      verbatim — unlike raw JSON, whose `[` `]` would be escaped.
 *   2. **Back-compat.** {@link decodeInlineQueryPayload} returns `null` for any
 *      non-`v2:` payload, so a text block is left to the text readers
 *      (`query-text.ts` tells the older text from the search syntax), and old
 *      blocks keep rendering exactly as before.
 */

import { base64UrlToUtf8, utf8ToBase64Url } from '@/lib/base64url'
import type { FilterExpr, SortKey } from '@/lib/bindings'
import { type ColumnFilter, readColumnFilters } from '@/lib/column-filter'
import { readSortKeys } from '@/lib/column-sort'

/** The decoded structured payload of a `v2:` inline query block. */
export interface InlineQuerySpec {
  /** The compiled engine filter tree, run verbatim by `run_advanced_query`. */
  filter: FilterExpr
  /** Render matches as a table (vs. the default list). */
  table: boolean
  /**
   * The table's columns after Content, in order, as property keys.
   * Absent: derived from the properties the loaded rows carry.
   */
  columns?: string[]
  /** The table's sort. Absent: the engine's own order. */
  sort?: SortKey[]
  /** What the table's headings filter by, beside `filter`. */
  filters?: ColumnFilter[]
}

/** Marker prefix that distinguishes a structured payload from legacy text. */
export const INLINE_QUERY_V2_PREFIX = 'v2:'

// The base64url codec this payload format is built on lives in
// `@/lib/base64url`, shared with the tauri mock's keyset cursor, which uses
// the identical `URL_SAFE_NO_PAD` encoding.
// Its markdown-safety argument is the one stated at the top of this file:
// the `A–Z a–z 0–9 - _` alphabet contains none of the characters the markdown
// serializer escapes.

/**
 * Serialize a spec into the inner payload of `{{query <payload>}}` (i.e. the
 * `v2:<base64url>` string, WITHOUT the surrounding delimiters). The caller wraps
 * it: `` `{{query ${encodeInlineQueryPayload(spec)}}}` ``.
 */
export function encodeInlineQueryPayload(spec: InlineQuerySpec): string {
  const json = JSON.stringify({
    filter: spec.filter,
    ...(spec.table ? { table: true } : {}),
    ...(spec.columns ? { columns: spec.columns } : {}),
    ...(spec.sort ? { sort: spec.sort } : {}),
    ...(spec.filters ? { filters: spec.filters } : {}),
  })
  return INLINE_QUERY_V2_PREFIX + utf8ToBase64Url(json)
}

/**
 * True when `value` is a well-formed `FilterExpr` tree: every node is a known
 * variant whose `primitive` / `child` / `children` field is present. Leaf
 * primitives are only checked to be objects; the engine validates their fields.
 */
export function isFilterExpr(value: unknown): value is FilterExpr {
  if (typeof value !== 'object' || value === null) return false
  const node = value as { type?: unknown; primitive?: unknown; child?: unknown; children?: unknown }
  if (node.type === 'Leaf') return typeof node.primitive === 'object' && node.primitive !== null
  if (node.type === 'Not') return isFilterExpr(node.child)
  if (node.type === 'And' || node.type === 'Or') {
    return Array.isArray(node.children) && node.children.every(isFilterExpr)
  }
  return false
}

/**
 * Parse the inner payload of a `{{query …}}` block. Returns the structured spec
 * for a well-formed `v2:` payload, or `null` for anything else — a text query,
 * or a corrupt/garbled `v2:` payload — so the caller reads it as text. Never
 * throws.
 */
export function decodeInlineQueryPayload(payload: string): InlineQuerySpec | null {
  const trimmed = payload.trim()
  if (!trimmed.startsWith(INLINE_QUERY_V2_PREFIX)) return null
  try {
    const json = base64UrlToUtf8(trimmed.slice(INLINE_QUERY_V2_PREFIX.length))
    const parsed: unknown = JSON.parse(json)
    if (typeof parsed !== 'object' || parsed === null) return null
    const { filter, table, columns, sort, filters } = parsed as {
      filter?: unknown
      table?: unknown
      columns?: unknown
      sort?: unknown
      filters?: unknown
    }
    if (!isFilterExpr(filter)) return null
    const spec: InlineQuerySpec = { filter, table: table === true }
    if (Array.isArray(columns) && columns.every((c) => typeof c === 'string')) {
      spec.columns = columns
    }
    const sortKeys = readSortKeys(sort)
    if (sortKeys.length > 0) spec.sort = sortKeys
    const columnFilters = readColumnFilters(filters)
    if (columnFilters.length > 0) spec.filters = columnFilters
    return spec
  } catch {
    return null
  }
}

/** True when a `{{query …}}` payload is the structured `v2:` form. */
export function isInlineQueryV2(payload: string): boolean {
  return payload.trim().startsWith(INLINE_QUERY_V2_PREFIX)
}

/** Count the leaf (single-primitive) conditions in a `FilterExpr` tree. */
export function countFilterLeaves(expr: FilterExpr): number {
  switch (expr.type) {
    case 'Leaf': {
      return 1
    }
    case 'Not': {
      return countFilterLeaves(expr.child)
    }
    case 'And':
    case 'Or': {
      return expr.children.reduce((sum, child) => sum + countFilterLeaves(child), 0)
    }
  }
}
