/** Parsed property filter from shorthand syntax (property:key=value). */
export interface PropertyFilter {
  key: string
  value: string
  operator?: 'eq' | 'neq' | 'lt' | 'gt' | 'lte' | 'gte' | undefined // default: 'eq'
}

/** Map operator symbol to PropertyFilter operator name. */
const OPERATOR_MAP: Record<string, PropertyFilter['operator']> = {
  '>=': 'gte',
  '<=': 'lte',
  '!=': 'neq',
  '>': 'gt',
  '<': 'lt',
  '=': 'eq',
}

/** Map PropertyFilter operator name to display symbol. */
export const OPERATOR_SYMBOLS: Record<string, string> = {
  eq: '=',
  neq: '≠',
  lt: '<',
  gt: '>',
  lte: '≤',
  gte: '≥',
}

/**
 * Canonical comparison operators recognised inside `property:key{op}value`
 * shorthand. Kept in the same multi-char-first order the parser matches them
 * (`>=`, `<=`, `!=` before the single-char `>`, `<`, `=`) so an autocomplete
 * hint never offers a single-char operator that would shadow a two-char one.
 *
 * Single source of truth: `parseQueryExpression`'s opMatch regex
 * (`^([\p{L}\p{M}\p{N}_-]+)(>=|<=|!=|>|<|=)(.+)$`). Update both together.
 */
export const QUERY_OPERATORS = ['>=', '<=', '!=', '>', '<', '='] as const

/**
 * Canonical token *prefixes* (the part before the first `:`) that
 * `parseQueryExpression` understands. `tag` and `property` are the modern
 * shorthand; `type`, `expr`, `key`, `value`, `target` are the legacy explicit
 * form. An autocomplete hint sources its key vocabulary from here so it can
 * never diverge from what the parser actually accepts.
 */
export const QUERY_KEYS = ['tag', 'property', 'type', 'expr', 'key', 'value', 'target'] as const

/**
 * Values the legacy `type:` key accepts (`type:tag`, `type:property`,
 * `type:backlinks`). Mirrors the `explicitType` cast in
 * `parseQueryExpression`.
 */
export const QUERY_TYPE_VALUES = ['tag', 'property', 'backlinks'] as const

/**
 * Well-known property keys that the inline query resolver
 * (`propertyFilterToExpr` in `inline-query-resolve.ts`) maps to their own
 * filters rather than a plain property match. Offered as completions for the
 * `property:` shorthand's key segment.
 */
export const QUERY_PROPERTY_KEYS = ['todo_state', 'priority', 'due_date'] as const

/** Parse a query expression string into structured params.
 *
 * Supports both the legacy explicit-type syntax and the new shorthand:
 * - Legacy: `type:tag expr:project` or `type:property key:X value:Y`
 * - Shorthand: `property:key=value` and `tag:prefix`
 *
 * Multiple shorthand tokens are collected and produce a `'filtered'` type
 * with AND semantics.
 */
export function parseQueryExpression(expr: string): {
  type: 'tag' | 'property' | 'backlinks' | 'filtered' | 'unknown'
  params: Record<string, string>
  propertyFilters: PropertyFilter[]
  tagFilters: string[]
} {
  // The markdown serializer escapes parser-significant characters (`\`,
  // `*`, `` ` ``, `~`, `=`, `[`, `]`, `#[`) in block content. Round-tripped
  // `{{query ...}}` blocks therefore arrive here with escaped `=`, which
  // breaks property-shorthand parsing (`property:key=value`). Unescape the
  // Common single-char escapes before tokenising.
  const unescaped = expr.replace(/\\([\\*`~=[\]#])/g, '$1')
  const parts = unescaped.split(/\s/)
  const params: Record<string, string> = {}
  const propertyFilters: PropertyFilter[] = []
  const tagFilters: string[] = []

  for (const part of parts) {
    const colonIdx = part.indexOf(':')
    if (colonIdx > 0) {
      const prefix = part.slice(0, colonIdx)
      const rest = part.slice(colonIdx + 1)

      if (prefix === 'property') {
        // Shorthand: property:key{op}value  (>=, <=, != matched before >, <, =)
        const opMatch = rest.match(/^([\p{L}\p{M}\p{N}_-]+)(>=|<=|!=|>|<|=)(.+)/u)
        if (opMatch) {
          propertyFilters.push({
            key: opMatch[1] as string,
            value: opMatch[3] as string,
            operator: OPERATOR_MAP[opMatch[2] as string],
          })
        } else {
          // Malformed shorthand (empty/invalid key, or an operator with no
          // value after it) — don't silently drop the token. Fall
          // through to the same "unrecognised token" handling every other
          // prefix already gets below, so the raw text survives into
          // `params` instead of vanishing with no filter, no param, and no
          // error.
          params[prefix] = rest
        }
      } else if (prefix === 'tag' && rest !== '') {
        // Shorthand: tag:prefix
        tagFilters.push(rest)
      } else {
        params[prefix] = rest
      }
    }
  }

  // If shorthand filters were found, treat as a 'filtered' query
  if (propertyFilters.length > 0 || tagFilters.length > 0) {
    return { type: 'filtered', params, propertyFilters, tagFilters }
  }

  const explicitType = params['type'] as 'tag' | 'property' | 'backlinks' | undefined
  return { type: explicitType ?? 'unknown', params, propertyFilters, tagFilters }
}

/** Whether a block's `text` is a query, shown as its results rather than as text. */
export function isQueryBlockText(text: string): boolean {
  return text.startsWith('{{query ') && text.endsWith('}}')
}

/**
 * Whether a query from the builder takes the place of a block's `text`: nothing,
 * or a query. A block holding text keeps it, and the query goes into a new block
 * below, after the block's children.
 */
export function takesBuiltQuery(text: string): boolean {
  const held = text.trim()
  return held === '' || isQueryBlockText(held)
}
