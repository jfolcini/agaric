/**
 * What a table's headings filter by: read and written as data and as the
 * `filters:` word of a text query, and compiled to the engine's own filters,
 * which run beside those of the query or the tag.
 */

import type {
  DatePredicate,
  FilterExpr,
  FilterPrimitive,
  PropertyDefinition,
  PropertyPredicate,
} from '@/lib/bindings'
import { leafOf } from '@/lib/search-query/compile-filter'
import { resolveNamedDate } from '@/lib/search-query/resolve-date'

/** What a column of each kind can be asked, in the order offered. */
const KIND_OPS = {
  text: ['contains', 'is', 'starts'],
  number: ['eq', 'ne', 'lt', 'lte', 'gt', 'gte', 'between'],
  // `within` is one of `DATE_WORDS`, read on the day the table is.
  date: ['on', 'before', 'after', 'during', 'within'],
  options: ['any', 'none'],
  checkbox: ['checked', 'unchecked'],
  page: ['page', 'not-page'],
} as const satisfies Record<string, readonly string[]>

const PRESENCE_OPS = ['set', 'empty'] as const

export type ColumnKind = keyof typeof KIND_OPS
export type ColumnFilterOp = (typeof KIND_OPS)[ColumnKind][number] | (typeof PRESENCE_OPS)[number]

export const DATE_WORDS = [
  'today',
  'yesterday',
  'this-week',
  'next-week',
  'this-month',
  'overdue',
  'older',
] as const

/** `this-week` is `…date.thisWeek`: an i18n key has no hyphen. */
export const dateWordLabel = (word: string): string =>
  `queryResult.filter.date.${word.replace(/-./g, (hyphen) => hyphen.charAt(1).toUpperCase())}`

export interface ColumnFilter {
  /** The property key the column stands for, a task field's own name included. */
  column: string
  op: ColumnFilterOp
  /** Numbers and days as text; a page as {@link pageValue} has it. */
  values: string[]
}

export const opsOfKind = (kind: ColumnKind): readonly ColumnFilterOp[] => [
  ...KIND_OPS[kind],
  ...PRESENCE_OPS,
]

/** How many values `op` asks for: a range two, a choice of options one or more. */
export function valueCount(op: ColumnFilterOp): 0 | 1 | 2 | 'many' {
  if (op === 'any' || op === 'none') return 'many'
  if (op === 'between' || op === 'during') return 2
  return ['checked', 'unchecked', 'set', 'empty'].includes(op) ? 0 : 1
}

const TYPE_KINDS: Readonly<Record<string, ColumnKind>> = {
  number: 'number',
  date: 'date',
  datetime: 'date',
  select: 'options',
  boolean: 'checkbox',
  ref: 'page',
}

/** The kind of a column by its key's definition; one nobody declared holds text. */
export function columnKind(def: PropertyDefinition | undefined): ColumnKind {
  return TYPE_KINDS[def?.value_type ?? ''] ?? 'text'
}

/** A page as a value: its link, which an export and an import carry over to the new page. */
export const pageValue = (id: string): string => `[[${id}]]`
export const pageOfValue = (value: string): string => value.replace(/^\[\[|\]\]$/g, '')

/** Whether `filter` names a page, whose id means nothing in another vault. */
export const namesPage = ({ op }: ColumnFilter): boolean => op === 'page' || op === 'not-page'

const OPS: ReadonlySet<string> = new Set([...Object.values(KIND_OPS).flat(), ...PRESENCE_OPS])

function isColumnFilter(value: unknown): value is ColumnFilter {
  if (typeof value !== 'object' || value === null) return false
  const { column, op, values } = value as Partial<Record<keyof ColumnFilter, unknown>>
  if (typeof column !== 'string' || typeof op !== 'string' || !OPS.has(op)) return false
  if (!Array.isArray(values) || !values.every((v) => typeof v === 'string')) return false
  const count = valueCount(op as ColumnFilterOp)
  return count === 'many' ? values.length > 0 : values.length === count
}

export function readColumnFilters(value: unknown): ColumnFilter[] {
  return Array.isArray(value) ? value.filter(isColumnFilter) : []
}

/** `filters` with `added`, once when it is one of them already. */
export function addColumnFilter(
  filters: readonly ColumnFilter[],
  added: ColumnFilter,
): ColumnFilter[] {
  const word = filterWord([added])
  return [...filters.filter((one) => filterWord([one]) !== word), added]
}

/** `filters` with `next` in the place of the one at `index`, once when it is one of the others. */
export function changeColumnFilter(
  filters: readonly ColumnFilter[],
  index: number,
  next: ColumnFilter,
): ColumnFilter[] {
  const word = filterWord([next])
  return filters.flatMap((one, i) =>
    i === index ? [next] : filterWord([one]) === word ? [] : [one],
  )
}

// ── The word of a text query ────────────────────────────────────────────

/** Percent-encoded, with the characters Markdown and the search syntax read: a `_` only outside a word. */
const encodePart = (text: string): string =>
  encodeURIComponent(text).replace(
    /[*~()]|(?<![a-z0-9])_|_(?![a-z0-9])/gi,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  )

/** `rating:gte:4,shelf:any:read|reading`. A page keeps its link as it is written in a note. */
export function filterWord(filters: readonly ColumnFilter[]): string {
  return filters
    .map((filter) =>
      [
        encodePart(filter.column),
        filter.op,
        ...(filter.values.length > 0
          ? [filter.values.map((v) => (namesPage(filter) ? v : encodePart(v))).join('|')]
          : []),
      ].join(':'),
    )
    .join(',')
}

export function parseFilterWord(word: string): ColumnFilter[] {
  try {
    return readColumnFilters(
      word.split(',').map((item) => {
        const [column = '', op = '', values] = item.split(':')
        return {
          column: decodeURIComponent(column),
          op,
          values: values === undefined ? [] : values.split('|').map(decodeURIComponent),
        }
      }),
    )
  } catch {
    // A `%` that encodes nothing, typed by hand.
    return []
  }
}

// ── To the engine's filters ─────────────────────────────────────────────

const or = (children: FilterExpr[]): FilterExpr =>
  children.length === 1 ? (children[0] as FilterExpr) : { type: 'Or', children }
const not = (child: FilterExpr): FilterExpr => ({ type: 'Not', child })

/** The days `filter` asks for; `null` when it asks for none. */
function datePredicate({ op, values }: ColumnFilter, today: Date): DatePredicate | null {
  const [date = '', to = ''] = values
  if (op === 'on') return { type: 'On', date }
  if (op === 'before') return { type: 'Before', date }
  if (op === 'after') return { type: 'After', date }
  if (op === 'during') return { type: 'Between', from: date, to }
  return op === 'within' ? resolveNamedDate(date, today) : null
}

function fieldExpr(filter: ColumnFilter, today: Date): FilterExpr | null {
  const { column, op, values } = filter
  if (column === 'todo_state' || column === 'priority') {
    const type = column === 'priority' ? 'Priority' : 'State'
    const leaf = (over: { is_null: boolean; exclude: boolean; values: string[] }): FilterExpr =>
      leafOf({ type, ...over } as FilterPrimitive)
    if (op === 'empty') return leaf({ values: [], is_null: true, exclude: false })
    if (op === 'set') return leaf({ values: [], is_null: true, exclude: true })
    return leaf({ values, is_null: false, exclude: op === 'none' })
  }
  if (column === 'due_date' || column === 'scheduled_date') {
    const leaf = (predicate: DatePredicate): FilterExpr =>
      leafOf({ type: column === 'due_date' ? 'DueDate' : 'Scheduled', predicate })
    if (op === 'empty') return leaf({ type: 'IsNull' })
    if (op === 'set') return not(leaf({ type: 'IsNull' }))
    const predicate = datePredicate(filter, today)
    return predicate && leaf(predicate)
  }
  return null
}

const NUMBER_OPS = {
  eq: 'Eq',
  ne: 'Ne',
  lt: 'Lt',
  lte: 'Lte',
  gt: 'Gt',
  gte: 'Gte',
} as const
const isNumberOp = (op: ColumnFilterOp): op is keyof typeof NUMBER_OPS => op in NUMBER_OPS

function dayPredicate(date: DatePredicate): PropertyPredicate | null {
  const day = (value: string) => ({ type: 'Date', value }) as const
  switch (date.type) {
    case 'On': {
      return { type: 'Eq', value: day(date.date) }
    }
    case 'Before': {
      return { type: 'Lt', value: day(date.date) }
    }
    case 'After': {
      return { type: 'Gt', value: day(date.date) }
    }
    case 'Between': {
      return { type: 'Between', from: day(date.from), to: day(date.to) }
    }
    case 'IsNull':
    case 'OnOrAfter':
    case 'OnOrBefore': {
      return null
    }
  }
}

function propertyPredicate(filter: ColumnFilter, today: Date): PropertyPredicate | null {
  const { op, values } = filter
  const [first = '', second = ''] = values
  const text = { type: 'Text', value: first } as const
  const number = (value: string) => ({ type: 'Num', value: Number(value) }) as const
  if (isNumberOp(op)) return { type: NUMBER_OPS[op], value: number(first) }
  switch (op) {
    case 'set': {
      return { type: 'Exists' }
    }
    case 'empty': {
      return { type: 'NotExists' }
    }
    case 'contains': {
      return { type: 'Contains', value: text }
    }
    case 'is': {
      return { type: 'Eq', value: text }
    }
    case 'starts': {
      return { type: 'StartsWith', value: text }
    }
    case 'between': {
      return { type: 'Between', from: number(first), to: number(second) }
    }
    // The engine reads the text `true` as a ticked box.
    case 'checked': {
      return { type: 'Eq', value: { type: 'Text', value: 'true' } }
    }
    // A box nobody has touched is not checked either.
    case 'unchecked': {
      return { type: 'Ne', value: { type: 'Text', value: 'true' } }
    }
    case 'page':
    case 'not-page': {
      return {
        type: op === 'page' ? 'Eq' : 'Ne',
        value: { type: 'Ref', value: pageOfValue(first) },
      }
    }
    case 'on':
    case 'before':
    case 'after':
    case 'during':
    case 'within': {
      const date = datePredicate(filter, today)
      return date && dayPredicate(date)
    }
    case 'any':
    case 'none': {
      return null
    }
  }
}

function filterExpr(filter: ColumnFilter, today: Date): FilterExpr | null {
  const field = fieldExpr(filter, today)
  if (field) return field
  const has = (predicate: PropertyPredicate): FilterExpr =>
    leafOf({ type: 'HasProperty', key: filter.column, predicate })
  if (filter.op === 'any' || filter.op === 'none') {
    const any = or(
      filter.values.map((value) => has({ type: 'Eq', value: { type: 'Text', value } })),
    )
    return filter.op === 'any' ? any : not(any)
  }
  const predicate = propertyPredicate(filter, today)
  return predicate && has(predicate)
}

/** `filter` and every one of `filters`, a word such as *this week* read on `today`. */
export function withColumnFilters(
  filter: FilterExpr,
  filters: readonly ColumnFilter[],
  today: Date = new Date(),
): FilterExpr {
  const added = filters.flatMap((one) => filterExpr(one, today) ?? [])
  return added.length === 0 ? filter : { type: 'And', children: [filter, ...added] }
}
