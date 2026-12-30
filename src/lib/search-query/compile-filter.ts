/**
 * Compile parsed search syntax to the `FilterExpr` the engines run: one AND
 * run's conditions as search adds them, and an OR tree of them. Shared
 * by a query block's text (`query-text.ts`) and the search box's `filter_expr`,
 * and kept free of the editor's imports, which would follow the search box
 * into the entry chunk.
 */

import type {
  DatePredicate,
  FilterExpr,
  FilterPrimitive,
  PropertyPredicate,
  PropertyValue,
  Relation,
} from '@/lib/bindings'
import { prepareGlobs } from '@/lib/search-query/glob-validate'
import {
  pageRef,
  readOrdered,
  readRange,
  readsAsTyped,
  readToday,
  THIS_PAGE,
} from '@/lib/search-query/property-value'
import { iso, resolveNamedDate } from '@/lib/search-query/resolve-date'
import type {
  DateFilterValue,
  FilterNode,
  FilterToken,
  PropOp,
  SearchQueryAST,
} from '@/lib/search-query/types'

/**
 * Page ids by title, for the titles a query names; a title no page holds is
 * absent. The empty title is the page the query is on.
 */
export type PageIds = ReadonlyMap<string, string>

const NO_PAGES: PageIds = new Map()

/** What each `on-page:(…)` token's own query compiles to. */
export type Matchers = ReadonlyMap<FilterToken, FilterExpr>

const NO_MATCHERS: Matchers = new Map()

/** The leaf of `by` over `matcher`. */
function relatedLeaf(by: string, matcher: FilterExpr): FilterPrimitive {
  if (by === 'parent') return { type: 'HasParentMatching', matcher }
  return { type: 'Related', by: relationOf(by), matcher }
}

function relationOf(by: string): Relation {
  switch (by) {
    case 'on-page': {
      return { type: 'Page' }
    }
    case 'below': {
      return { type: 'Below' }
    }
    case 'links-to': {
      return { type: 'LinksTo' }
    }
    case 'linked-from': {
      return { type: 'LinkedFrom' }
    }
    default: {
      return { type: 'Property', key: by.slice('prop:'.length) }
    }
  }
}

/** A block chip's id (`[[ULID]]`), which names a page as its title does. */
const CHIP_ID = /^[0-9A-Z]{26}$/

const pageIdOf = (name: string, pages: PageIds): string | undefined =>
  CHIP_ID.test(name) ? name : pages.get(name)

/** The title a token names a page by, or `null` when it names none or holds a chip's id. */
export function pageTitleOf(token: FilterToken): string | null {
  const name = pageNameOf(token)
  return name === null || name === '' || CHIP_ID.test(name) ? null : name
}

/** The id of the chip a token names a page by, or `null`. */
export function chipPageId(token: FilterToken): string | null {
  const name = pageNameOf(token)
  return name !== null && CHIP_ID.test(name) ? name : null
}

/** The page a token names, as its title or a chip's id; empty for the page the query is on. */
export function pageNameOf(token: FilterToken): string | null {
  if (token.kind === 'linksTo' || token.kind === 'linkedFrom') return token.value
  if (token.kind !== 'prop' && token.kind !== 'notProp') return null
  if (token.op !== undefined || token.quoted) return null
  return token.value === THIS_PAGE ? '' : pageRef(token.value)
}

/**
 * `resolve_date_filter` + `meta_date_to_primitive` (Rust): a date token as search runs it on `today`,
 * or, with no day, a word such as `this-week` left as itself (`withRelativeRead`).
 */
function datePredicate(value: DateFilterValue, today: Date | null): DatePredicate | null {
  if (value.kind === 'named') {
    if (value.name === 'none') return { type: 'IsNull' }
    return today ? resolveNamedDate(value.name, today) : { type: 'On', date: value.name }
  }
  if (value.kind === 'range') return { type: 'Between', from: value.from, to: value.to }
  const { date } = value
  switch (value.op) {
    case '<': {
      return { type: 'Before', date }
    }
    case '<=': {
      return { type: 'OnOrBefore', date }
    }
    case '=': {
      return { type: 'On', date }
    }
    case '>=': {
      return { type: 'OnOrAfter', date }
    }
    case '>': {
      return { type: 'After', date }
    }
  }
}

/**
 * A `path:` / `not-path:` token as the prepared patterns search binds
 * (`prepare_globs`). The query engine prepares a `PathGlob` pattern itself,
 * which changes nothing in one that is prepared.
 */
export function pathPatterns(token: FilterToken): string[] {
  return isPath(token) ? prepareGlobs([token.value]) : []
}

const isPath = (token: FilterToken) => token.kind === 'pathInclude' || token.kind === 'pathExclude'

/** One `State` / `Priority` leaf over `values`, `none` as the null bucket, as search builds it. */
function membership(
  type: 'State' | 'Priority',
  values: string[],
  exclude: boolean,
): FilterPrimitive | null {
  const named = [...new Set(values.filter((v) => v.toLowerCase() !== 'none'))]
  const isNull = values.some((v) => v.toLowerCase() === 'none')
  if (named.length === 0 && !isNull) return null
  return { type, values: named, is_null: isNull, exclude }
}

type MembershipKind =
  | 'state'
  | 'notState'
  | 'priority'
  | 'notPriority'
  | 'blockType'
  | 'notBlockType'

function valuesOf(filters: FilterToken[], kind: MembershipKind): string[] {
  return filters
    .filter((f): f is Extract<FilterToken, { kind: MembershipKind }> => f.kind === kind)
    .map((f) => f.value)
}

function blockType(values: string[], exclude: boolean): FilterPrimitive | null {
  return values.length === 0 ? null : { type: 'BlockType', values: [...new Set(values)], exclude }
}

const PROP_OPS = {
  '<': 'Lt',
  '<=': 'Lte',
  '>': 'Gt',
  '>=': 'Gte',
  '~=': 'Contains',
  '^=': 'StartsWith',
} as const satisfies Record<PropOp, PropertyPredicate['type']>

/** The predicate of `token` read as a `prop:`, or `null` when nothing can match it: a page no title holds, an empty range. */
function propertyPredicate(
  token: PropToken,
  today: Date | null,
  pages: PageIds,
): PropertyPredicate | null {
  const { op, quoted } = token
  if (op === '~=' || op === '^=') {
    return { type: PROP_OPS[op], value: { type: 'Text', value: token.value } }
  }
  const value = (!quoted && today && readToday(token.value)?.(iso(today))) || token.value
  const text: PropertyValue = { type: 'Text', value }
  if (op !== undefined) return { type: PROP_OPS[op], value: readOrdered(value) ?? text }
  if (quoted) return { type: 'Eq', value: text }
  if (value === '') return { type: 'Exists' }
  const page = pageNameOf(token)
  if (page !== null) {
    const id = pageIdOf(page, pages)
    return id === undefined ? null : { type: 'Eq', value: { type: 'Ref', value: id } }
  }
  const range = readRange(value)
  // `today` can pass the other end of its range, which then holds no day.
  if (range === 'invalid') return null
  if (range !== null) return { type: 'Between', ...range }
  return { type: 'Eq', value: readOrdered(value) ?? text }
}

type PropToken = Extract<FilterToken, { kind: 'prop' | 'notProp' }>

function propertyCondition(token: PropToken, today: Date | null, pages: PageIds): FilterExpr {
  const predicate = propertyPredicate(token, today, pages)
  const leaf = (p: PropertyPredicate): FilterExpr =>
    leafOf({ type: 'HasProperty', key: token.key.trim(), predicate: p })
  if (token.kind === 'prop') return predicate === null ? NOTHING : leaf(predicate)
  if (predicate?.type === 'Exists') return leaf({ type: 'NotExists' })
  if (predicate?.type === 'Eq') return leaf({ ...predicate, type: 'Ne' })
  return { type: 'Not', child: predicate === null ? NOTHING : leaf(predicate) }
}

/** What a page no title names matches: an `Or` of nothing. */
const NOTHING: FilterExpr = { type: 'Or', children: [] }

const EVERYTHING: FilterExpr = { type: 'And', children: [] }

export const leafOf = (primitive: FilterPrimitive): FilterExpr => ({ type: 'Leaf', primitive })

/** The conditions of a text whose every token can run, in the order search adds them. */
export function conditions(
  filters: FilterToken[],
  tagIds: string[],
  type: 'Tag' | 'TagUnder',
  today: Date | null,
  pages: PageIds = NO_PAGES,
  matchers: Matchers = NO_MATCHERS,
): FilterExpr[] {
  const out: FilterExpr[] = [...new Set(tagIds)].map((tag) => leafOf({ type, tag }))
  // Search ORs the page names to keep and drops a block on any name to leave out.
  const keep = filters
    .filter((f) => f.kind === 'pathInclude')
    .flatMap(pathPatterns)
    .map((pattern) => leafOf({ type: 'PathGlob', pattern, exclude: false }))
  if (keep.length === 1) out.push(...keep)
  else if (keep.length > 1) out.push({ type: 'Or', children: keep })
  for (const pattern of filters.filter((f) => f.kind === 'pathExclude').flatMap(pathPatterns)) {
    out.push(leafOf({ type: 'PathGlob', pattern, exclude: true }))
  }
  for (const primitive of [
    membership('State', valuesOf(filters, 'state'), false),
    membership('State', valuesOf(filters, 'notState'), true),
    membership('Priority', valuesOf(filters, 'priority'), false),
    membership('Priority', valuesOf(filters, 'notPriority'), true),
    blockType(valuesOf(filters, 'blockType'), false),
    blockType(valuesOf(filters, 'notBlockType'), true),
  ]) {
    if (primitive) out.push(leafOf(primitive))
  }
  for (const f of filters) {
    if (f.kind === 'prop' || f.kind === 'notProp') out.push(propertyCondition(f, today, pages))
    else if (f.kind === 'related') {
      const matcher = matchers.get(f)
      if (matcher) out.push(leafOf(relatedLeaf(f.by, matcher)))
    } else if (f.kind === 'created') out.push(leafOf({ type: 'Created', ...f.value }))
    else if (f.kind === 'linksTo' || f.kind === 'linkedFrom') {
      const id = pageIdOf(f.value, pages)
      if (id === undefined) out.push(NOTHING)
      else if (f.kind === 'linksTo') out.push(leafOf({ type: 'LinksTo', target: id }))
      else out.push(leafOf({ type: 'LinkedFrom', source: id }))
    }
  }
  for (const f of filters) {
    // `parse` leaves one valid `due:`, one `scheduled:` and one `edited:` at most.
    if (f.kind === 'edited') out.push(leafOf({ type: 'LastEdited', spec: f.value }))
    const predicate =
      f.kind === 'due' || f.kind === 'scheduled' ? datePredicate(f.value, today) : null
    if (predicate) out.push(leafOf({ type: f.kind === 'due' ? 'DueDate' : 'Scheduled', predicate }))
  }
  return out
}

/** The condition a `tag:` / `under:` / `not-tag:` token names, or `null` when no tag holds its name. */
export type TagCondition = (
  token: Extract<FilterToken, { kind: 'tag' | 'under' | 'notTag' }>,
) => FilterExpr | null

/** One AND run's conditions: its tags, then the rest in the order search adds them. */
function runConditions(
  tokens: FilterToken[],
  tagCondition: TagCondition,
  today: Date | null,
  pages: PageIds,
  matchers: Matchers,
): FilterExpr[] {
  const tags: FilterExpr[] = []
  for (const token of tokens) {
    if (token.kind !== 'tag' && token.kind !== 'under' && token.kind !== 'notTag') continue
    const found = tagCondition(token)
    const condition: FilterExpr | null =
      found && token.kind === 'notTag' ? { type: 'Not', child: found } : found
    if (condition && !tags.some((tag) => canonical(tag) === canonical(condition))) {
      tags.push(condition)
    }
  }
  return [...tags, ...conditions(tokens, [], 'Tag', today, pages, matchers)]
}

function compileNode(
  ast: SearchQueryAST,
  node: FilterNode,
  tagCondition: TagCondition,
  today: Date | null,
  pages: PageIds,
  matchers: Matchers,
): FilterExpr | null {
  if (node.kind === 'not') {
    const child = compileNode(ast, node.child, tagCondition, today, pages, matchers)
    return child && { type: 'Not', child }
  }
  if (node.kind === 'token') {
    const token = ast.filters[node.index]
    const run = token ? runConditions([token], tagCondition, today, pages, matchers) : []
    // A page name with no pattern in it leaves nothing out: an AND can drop it, an OR and a NOT cannot.
    if (run.length === 0) return token && isPath(token) ? EVERYTHING : null
    return run.length === 1 ? (run[0] as FilterExpr) : { type: 'And', children: run }
  }
  const groups = node.children.flatMap((child) => {
    if (node.kind === 'and' && child.kind === 'token') return []
    return compileNode(ast, child, tagCondition, today, pages, matchers) ?? []
  })
  if (node.kind === 'or') return { type: 'Or', children: groups }
  const tokens = node.children.flatMap((child) =>
    child.kind === 'token' ? (ast.filters[child.index] ?? []) : [],
  )
  return {
    type: 'And',
    children: [...runConditions(tokens, tagCondition, today, pages, matchers), ...groups],
  }
}

/**
 * The `FilterExpr` of a query whose filters have a tree (`ast.expr`): each
 * AND run compiled as a flat query's filters are, joined by the tree's `And`,
 * `Or` and `Not` nodes. An invalid token compiles to nothing.
 */
export function compileFilterTree(
  ast: SearchQueryAST & { expr: FilterNode },
  tagCondition: TagCondition,
  today: Date | null = new Date(),
  pages: PageIds = NO_PAGES,
  matchers: Matchers = NO_MATCHERS,
): FilterExpr {
  return compileNode(ast, ast.expr, tagCondition, today, pages, matchers) ?? EVERYTHING
}

/** Whether the search box's flat fields cannot hold `token`. */
function needsLeaf(token: FilterToken): boolean {
  switch (token.kind) {
    case 'prop':
    case 'notProp': {
      const { op, quoted, value } = token
      if (op !== undefined || quoted) return true
      return readsAsTyped(value) && readOrdered(value) === null
    }
    case 'due':
    case 'scheduled': {
      return token.value.kind === 'range'
    }
    case 'created':
    case 'blockType':
    case 'notBlockType':
    case 'linksTo':
    case 'linkedFrom': {
      return true
    }
    case 'tag':
    case 'under':
    case 'notTag':
    case 'pathInclude':
    case 'pathExclude':
    case 'state':
    case 'notState':
    case 'priority':
    case 'notPriority':
    case 'edited':
    // `parse` leaves the search box none.
    case 'related':
    case 'invalid': {
      return false
    }
  }
}

/** The query with a tree over all its filters when the search box has to send one, else `null`. */
export function searchTree(ast: SearchQueryAST): (SearchQueryAST & { expr: FilterNode }) | null {
  if (ast.expr) return { ...ast, expr: ast.expr }
  if (!ast.filters.some(needsLeaf)) return null
  const children = ast.filters.map((_, index): FilterNode => ({ kind: 'token', index }))
  return { ...ast, expr: { kind: 'and', children } }
}

/** A value with its object keys in one order, so two leaves compare whatever built them. */
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    typeof v === 'object' && v !== null && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).toSorted(([a], [b]) => a.localeCompare(b)))
      : v,
  )
}
