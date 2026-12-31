/**
 * A query block's text in the search box's syntax.
 *
 * After `{{query ` a block holds a structured `v2:` payload
 * (`inline-query-spec.ts`), the older query text (`parseQueryExpression`), or
 * the search syntax: read by the search box's own parser (`@/lib/search-query`)
 * and compiled here to the `FilterExpr` the query engine runs.
 *
 * The two texts share `tag:` and disagree on it. The older text's `tag:work`
 * is every tag whose name starts with `work`, attached or written inline, its
 * repeats OR'd; the search syntax's is the tag named `work` and the tags
 * nested under it (`work/urgent`), attached or written inline too, its repeats
 * AND'd. {@link isLegacyQueryText} therefore reads a block as the older
 * text when it uses a key only that text has, or its only keyed words are `tag:`
 * words without `#` (the older text skips a word with no key), which is every
 * such block stored before the search syntax was accepted, so none of them
 * changes its results. The older text is frozen:
 * read, never extended.
 *
 * `table:`, `columns:`, `sort:` and `filters:` are the view words both texts carry
 * (`readQueryColumns`, `readQuerySort`, `readQueryFilters`); the reader blanks them, so the search box never
 * registers them.
 */

import { ULID_RE } from '@/editor/markdown-common'
import { isEscapableChar } from '@/editor/markdown-parse/parser'
import type { FilterExpr, FilterPrimitive, Relation } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import { LAST_EDITED_BUCKETS } from '@/lib/last-edited'
import {
  type FilterToken,
  parseQuery,
  type SearchQueryAST,
  tokenize,
  unknownKeyWords,
} from '@/lib/search-query'
import { isOrWord } from '@/lib/search-query/classify-word'
import {
  canonical,
  compileFilterTree,
  conditions,
  leafOf,
  type PageIds,
  pageNameOf,
  pageTitleOf,
  pathPatterns,
} from '@/lib/search-query/compile-filter'
import { prepareGlobs } from '@/lib/search-query/glob-validate'
import { isIsoDate } from '@/lib/search-query/is-iso-date'
import {
  readRange,
  readsAsTyped,
  readToday,
  shiftDay,
  THIS_PAGE,
} from '@/lib/search-query/property-value'
import { quoteValueIfNeeded } from '@/lib/search-query/serialize'

/** The keys only the older query text reads (`parseQueryExpression` and its resolver). */
const LEGACY_ONLY_KEYS: ReadonlySet<string> = new Set([
  'property',
  'type',
  'expr',
  'key',
  'value',
  'target',
  'operator',
  'date',
])

const VIEW_WORD = /^(?:table|columns|sort|filters):/

/** The text as the editor shows it: the block's Markdown escapes decoded, as its parser decodes them. */
export function unescapeQueryText(text: string): string {
  return text.replace(/\\([\s\S])/g, (escape, ch: string) => (isEscapableChar(ch) ? ch : escape))
}

/** `word`'s key, the text before its first `:`, as the older text splits it. */
function wordKey(word: string): string {
  const colon = word.indexOf(':')
  return colon > 0 ? word.slice(0, colon) : ''
}

/** Whether a block's query text (not a `v2:` payload) is the older query text rather than the search syntax. */
export function isLegacyQueryText(expression: string): boolean {
  const words = unescapeQueryText(expression)
    .split(/\s+/)
    .filter((word) => word !== '' && !VIEW_WORD.test(word))
  if (words.some((word) => LEGACY_ONLY_KEYS.has(wordKey(word)))) return true
  // The older text skips a word without a key, so such words do not decide.
  const keyed = words.filter((word) => wordKey(word) !== '')
  return keyed.length > 0 && keyed.every((w) => w.startsWith('tag:') && !w.startsWith('tag:#'))
}

/** The search-syntax reading of a block's query text, and the text it was read from (for token spans). */
export function readQueryText(expression: string): { ast: SearchQueryAST; source: string } {
  let source = unescapeQueryText(expression)
  // Blanked, not cut: every token keeps its column.
  for (const token of tokenize(source)) {
    if (token.kind !== 'word' || !VIEW_WORD.test(token.text)) continue
    const [start, end] = token.span
    source = source.slice(0, start) + ' '.repeat(end - start) + source.slice(end)
  }
  return { ast: parseQuery(source), source }
}

/** A token the block cannot run, with the 1-based column it starts at. */
export interface QueryTextProblem {
  token: string
  column: number
  message: string
}

/**
 * What to run, or why not: the tokens the block cannot run, none when it holds
 * nothing to run at all. `fulltext` is the text outside every filter, empty for
 * none. `textOnly` marks what the builder's form has no control for (free text,
 * `under:`, a property's range or its `today`, an `edited:` date).
 */
export type CompiledQueryText =
  | { ok: true; filter: FilterExpr; fulltext: string; textOnly: boolean }
  | { ok: false; problems: QueryTextProblem[] }

export interface QueryTextDeps {
  /** The active space's tags, listed only when the text names one. */
  listTags: () => Promise<ReadonlyArray<{ tag_id: string; name: string }>>
  /** The id of the active space's page titled `title`, asked only for the `[[Title]]`s the text holds. */
  findPage: (title: string) => Promise<string | null>
}

/** A tag chip's id: a `#name` typed in the block is stored as `#[ULID]`, which reads as the tag `[ULID]`. */
export function chipTagId(value: string): string | null {
  const inner = value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : ''
  return ULID_RE.test(inner) ? inner : null
}

/** Why `token` cannot run in a query block, or `null` when it can. */
function tokenProblem(token: FilterToken): string | null {
  if (token.kind === 'invalid') return token.error
  try {
    pathPatterns(token)
    return null
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
}

/** Whether the builder's form has no control for `token`. */
function isTextOnly(token: FilterToken): boolean {
  if (token.kind === 'under') return true
  if (token.kind === 'prop' || token.kind === 'notProp') {
    if (token.quoted || token.op === '~=' || token.op === '^=') return false
    return (
      readToday(token.value) !== null || (token.op === undefined && readRange(token.value) !== null)
    )
  }
  if (token.kind === 'edited') return token.value.type === 'Range'
  // A word such as `tomorrow`, which the form would save as the day it is now.
  return (
    (token.kind === 'due' || token.kind === 'scheduled') &&
    token.value.kind === 'op' &&
    /^[a-z]/i.test(token.raw)
  )
}

/**
 * A token's tag, looked up by name in `tags` as the search box looks it up
 * (exact, any case) or a chip's own id; a name no tag holds is an `Or` of the
 * tags nested under it, and `null` with none.
 */
function tagConditionIn(
  tags: ReadonlyArray<{ tag_id: string; name: string }>,
  token: Extract<FilterToken, { kind: 'tag' | 'under' | 'notTag' }>,
): FilterExpr | null {
  const type = token.kind === 'under' ? 'TagUnder' : 'Tag'
  const name = token.value.normalize('NFC').toLowerCase()
  const id = chipTagId(token.value) ?? tags.find((tag) => tag.name.toLowerCase() === name)?.tag_id
  if (id !== undefined) return leafOf({ type, tag: id })
  const nested = tags.filter((tag) => tag.name.toLowerCase().startsWith(`${name}/`))
  if (nested.length === 0) return null
  return { type: 'Or', children: nested.map((tag) => leafOf({ type, tag: tag.tag_id })) }
}

/**
 * Compile a block's search-syntax query text to what the engine runs: a root
 * `And` over its conditions, as the builder writes it, and its free text as
 * the full-text term; or the tokens it cannot run, each with its column. A tag
 * is looked up by name in `tags` as the search box looks it up (exact, any
 * case), or is a chip's own id; the engine matches it with the tags nested
 * under it. A name no tag holds is an `Or` of the tags nested under it
 * (`projects` with only `projects/web`). A `[[Title]]` is looked up in `pages`.
 * A relative date is resolved on `today`, so on every run; with no day it stays
 * the word it is (`relative-filter.ts`).
 */
export function compileQueryTextWithTags(
  expression: string,
  tags: ReadonlyArray<{ tag_id: string; name: string }>,
  today: Date | null = new Date(),
  pages: PageIds = new Map(),
): CompiledQueryText {
  const { ast, source } = readQueryText(expression)
  return compileQuery(ast, source, { tags, today, pages })
}

interface Names {
  tags: ReadonlyArray<{ tag_id: string; name: string }>
  today: Date | null
  pages: PageIds
}

/** What the queries nested in `ast` compile to; the tokens of them that cannot run go to `problems`. */
function compileNested(
  ast: SearchQueryAST,
  names: Names,
  problems: QueryTextProblem[],
): { matchers: Map<FilterToken, FilterExpr>; nestedTextOnly: boolean } {
  const matchers = new Map<FilterToken, FilterExpr>()
  let nestedTextOnly = false
  for (const token of ast.filters) {
    if (token.kind !== 'related') continue
    const nested = compileQuery(token.query, token.raw, names)
    if (nested.ok) {
      matchers.set(token, nested.filter)
      nestedTextOnly ||= nested.textOnly
    } else {
      for (const p of nested.problems) problems.push({ ...p, column: p.column + token.at })
    }
  }
  return { matchers, nestedTextOnly }
}

/** Why the page `token` names cannot be found, or `null` when it can or it names none. */
function pageProblem(token: FilterToken, pages: PageIds): string | null {
  if (pageNameOf(token) === '' && !pages.has('')) return t('query.text.noThisPage')
  const title = pageTitleOf(token)
  return title === null || pages.has(title) ? null : t('query.text.unknownPage', { name: title })
}

/** `ast`, read from `source`, or the tokens of it that cannot run. */
function compileQuery(ast: SearchQueryAST, source: string, names: Names): CompiledQueryText {
  const { tags, today, pages } = names
  const problems: QueryTextProblem[] = []
  const at = (token: FilterToken) => ({
    token: source.slice(token.span[0], token.span[1]),
    column: token.span[0] + 1,
  })
  const { matchers, nestedTextOnly } = compileNested(ast, names, problems)
  for (const token of ast.filters) {
    const message = tokenProblem(token)
    if (message !== null) problems.push({ ...at(token), message })
    const page = pageProblem(token, pages)
    if (page !== null) problems.push({ ...at(token), message: page })
  }
  for (const word of unknownKeyWords(source, ast)) {
    problems.push({ token: word.source, column: word.span[0] + 1, message: word.error })
  }

  if (ast.expr) {
    const { expr } = ast
    let nestedOnly = false
    const tree = compileFilterTree(
      { ...ast, expr },
      (token) => {
        const condition = tagConditionIn(tags, token)
        if (condition === null) {
          problems.push({
            ...at(token),
            message: t('query.text.unknownTag', { name: token.value }),
          })
        } else if (condition.type === 'Or') {
          nestedOnly = true
        }
        return condition
      },
      today,
      pages,
      matchers,
    )
    if (problems.length > 0) {
      return { ok: false, problems: problems.toSorted((a, b) => a.column - b.column) }
    }
    return {
      ok: true,
      filter: tree,
      fulltext: ast.freeText,
      textOnly: ast.freeText !== '' || nestedOnly || nestedTextOnly || ast.filters.some(isTextOnly),
    }
  }

  const tagIds: string[] = []
  const nestedOnly: FilterExpr[] = []
  // The parser refuses `tag:` beside `under:`, so one `under:` means every tag is one.
  const tagLeaf = ast.filters.some((f) => f.kind === 'under') ? 'TagUnder' : 'Tag'
  for (const token of ast.filters.filter((f) => f.kind === 'tag' || f.kind === 'under')) {
    const name = token.value.normalize('NFC').toLowerCase()
    const id = chipTagId(token.value) ?? tags.find((tag) => tag.name.toLowerCase() === name)?.tag_id
    const nested = tags.filter((tag) => tag.name.toLowerCase().startsWith(`${name}/`))
    if (id !== undefined) {
      tagIds.push(id)
    } else if (nested.length > 0) {
      nestedOnly.push({
        type: 'Or',
        children: nested.map((tag) => ({
          type: 'Leaf',
          primitive: { type: tagLeaf, tag: tag.tag_id },
        })),
      })
    } else {
      problems.push({ ...at(token), message: t('query.text.unknownTag', { name: token.value }) })
    }
  }

  // `not-tag:` drops what `tag:` keeps, whatever `under:` widens.
  const excluded: FilterExpr[] = []
  for (const token of ast.filters.filter((f) => f.kind === 'notTag')) {
    const condition = tagConditionIn(tags, token)
    if (condition === null) {
      problems.push({ ...at(token), message: t('query.text.unknownTag', { name: token.value }) })
    } else {
      excluded.push({ type: 'Not', child: condition })
    }
  }

  if (problems.length > 0) {
    return { ok: false, problems: problems.toSorted((a, b) => a.column - b.column) }
  }
  const children = [
    ...conditions(ast.filters, tagIds, tagLeaf, today, pages, matchers),
    ...nestedOnly,
    ...excluded,
  ]
  // An empty `And` alone is every block in the space, never what an empty block asked for.
  if (children.length === 0 && ast.freeText === '') return { ok: false, problems: [] }
  return {
    ok: true,
    filter: { type: 'And', children },
    fulltext: ast.freeText,
    // A name standing for its nested tags would be saved as today's tags.
    textOnly:
      ast.freeText !== '' ||
      nestedOnly.length > 0 ||
      nestedTextOnly ||
      ast.filters.some(isTextOnly),
  }
}

/** The filters of `ast` and of every query nested in them. */
const everyToken = ({ filters }: SearchQueryAST): FilterToken[] =>
  filters.flatMap((f) => (f.kind === 'related' ? [f, ...everyToken(f.query)] : [f]))

/**
 * {@link compileQueryTextWithTags} over the space's tags and pages, asked for
 * only when the text names one. `thisPage` is the page the block is on.
 */
export async function compileQueryText(
  expression: string,
  deps: QueryTextDeps,
  thisPage: string | null = null,
  today: Date | null = new Date(),
): Promise<CompiledQueryText> {
  const filters = everyToken(readQueryText(expression).ast)
  const namesATag = filters.some(
    (f) =>
      (f.kind === 'tag' || f.kind === 'under' || f.kind === 'notTag') &&
      chipTagId(f.value) === null,
  )
  const titles = [...new Set(filters.map(pageTitleOf).filter((title) => title !== null))]
  const [tags, ids] = await Promise.all([
    namesATag ? deps.listTags() : [],
    Promise.all(titles.map(deps.findPage)),
  ])
  const pages = new Map<string, string>(thisPage ? [['', thisPage]] : [])
  titles.forEach((title, i) => {
    const id = ids[i]
    if (id) pages.set(title, id)
  })
  return compileQueryTextWithTags(expression, tags, today, pages)
}

/** A page as a filter names it: its link, or `this-page`. */
const pageWord = (id: string): string => (id === THIS_PAGE ? id : `[[${id}]]`)

const DATE_OPS = { Before: '<', OnOrBefore: '<=', On: '', OnOrAfter: '>=', After: '>' } as const

const signed = ({ exclude }: { exclude?: boolean }, prefix: string): string =>
  exclude ? `not-${prefix}` : prefix

/** The words a leaf would be in the search syntax; none for a leaf the syntax has no token for. */
function leafWords(leaf: FilterPrimitive): string[] {
  if ('matcher' in leaf) return relatedWords(leaf)
  switch (leaf.type) {
    case 'Tag': {
      return [`#[${leaf.tag}]`]
    }
    case 'PathGlob': {
      const prefix = signed(leaf, 'path:')
      return [prefix + quoteValueIfNeeded(leaf.pattern, prefix)]
    }
    case 'State':
    case 'Priority': {
      return valueWords(leaf)
    }
    case 'BlockType': {
      const prefix = signed(leaf, 'block-type:')
      return leaf.values.map((value) => prefix + value)
    }
    case 'LinksTo': {
      return [`links-to:${pageWord(leaf.target)}`]
    }
    case 'LinkedFrom': {
      return [`linked-from:${pageWord(leaf.source)}`]
    }
    case 'Created': {
      return createdWords(leaf)
    }
    case 'HasProperty': {
      return propertyWords(leaf)
    }
    case 'DueDate':
    case 'Scheduled': {
      return dateWords(leaf)
    }
    case 'LastEdited': {
      return editedWords(leaf)
    }
    case 'CaseSensitive':
    case 'ChildOf':
    case 'HasNoInboundLinks':
    case 'Orphan':
    case 'Regex':
    case 'Snippet':
    case 'Space':
    case 'Stub':
    case 'TagOrRef':
    case 'TagUnder':
    case 'WholeWord':
    // A `v2:` query's leaf is only checked to be an object; its `type` can be one this build lacks.
    default: {
      return []
    }
  }
}

function relatedWords(
  leaf: Extract<FilterPrimitive, { type: 'HasParentMatching' | 'Related' }>,
): string[] {
  const by = leaf.type === 'Related' ? relationWord(leaf.by) : 'parent'
  const words = exprWords(leaf.matcher)
  return words === null ? [] : [`${by}:(${words})`]
}

function relationWord(by: Relation): string {
  switch (by.type) {
    case 'Page': {
      return 'on-page'
    }
    case 'LinksTo': {
      return 'links-to'
    }
    case 'LinkedFrom': {
      return 'linked-from'
    }
    case 'Below': {
      return 'below'
    }
    case 'Property': {
      return `prop:${by.key}`
    }
  }
}

function valueWords(leaf: Extract<FilterPrimitive, { type: 'State' | 'Priority' }>): string[] {
  const prefix = signed(leaf, `${leaf.type.toLowerCase()}:`)
  return [...leaf.values, ...(leaf.is_null ? ['none'] : [])].map((value) => prefix + value)
}

const PROPERTY_OPS = {
  Eq: '=',
  Ne: '=',
  Lt: '<',
  Lte: '<=',
  Gt: '>',
  Gte: '>=',
  Contains: '~=',
  StartsWith: '^=',
} as const

function propertyWords(leaf: Extract<FilterPrimitive, { type: 'HasProperty' }>): string[] {
  const { key, predicate } = leaf
  const exclude = predicate.type === 'Ne' || predicate.type === 'NotExists'
  const name = `${exclude ? 'not-prop' : 'prop'}:${key}`
  if (predicate.type === 'Exists' || predicate.type === 'NotExists') return [`${name}=`]
  if (predicate.type === 'Between') {
    return [`${name}=${predicate.from.value}..${predicate.to.value}`]
  }
  const prefix = name + PROPERTY_OPS[predicate.type]
  const { type, value } = predicate.value
  if (type === 'Ref') return [`${prefix}${pageWord(value)}`]
  if (type !== 'Text') return [`${prefix}${value}`]
  return [prefix + (readsAsTyped(value) ? `"${value}"` : quoteValueIfNeeded(value, prefix))]
}

function dateWords(leaf: Extract<FilterPrimitive, { type: 'DueDate' | 'Scheduled' }>): string[] {
  const { predicate } = leaf
  const prefix = leaf.type === 'DueDate' ? 'due:' : 'scheduled:'
  if (predicate.type === 'IsNull') return [`${prefix}none`]
  if (predicate.type === 'Between') return [`${prefix}${predicate.from}..${predicate.to}`]
  return [prefix + DATE_OPS[predicate.type] + predicate.date]
}

function createdWords({ after, before }: Extract<FilterPrimitive, { type: 'Created' }>): string[] {
  if (after === null) return before === null ? [] : [`created:<${before}`]
  if (before === null) return [`created:>=${after}`]
  if (!isIsoDate(before)) return []
  const last = shiftDay(before, -1)
  return [`created:${last === after ? after : `${after}..${last}`}`]
}

/** A named window by its word, any other number of days as `Nd`; no words for a date's instants or a custom "older than". */
function editedWords({ spec }: Extract<FilterPrimitive, { type: 'LastEdited' }>): string[] {
  const bucket = LAST_EDITED_BUCKETS.find((b) => canonical(b.spec) === canonical(spec))
  if (bucket) return [`edited:${bucket.word}`]
  return spec.type === 'Rolling' ? [`edited:${spec.days}d`] : []
}

function preparedPath({
  pattern,
  exclude,
}: Extract<FilterPrimitive, { type: 'PathGlob' }>): FilterExpr | null {
  try {
    const leaves = prepareGlobs([pattern]).map((p) =>
      leafOf({ type: 'PathGlob', pattern: p, exclude }),
    )
    if (leaves.length === 1) return leaves[0] as FilterExpr
    // No pattern at all leaves nothing out, as an empty AND.
    return { type: exclude || leaves.length === 0 ? 'And' : 'Or', children: leaves }
  } catch {
    return null
  }
}

/** `expr` with nested nodes of one kind flattened, single children unwrapped and children sorted, so two trees compare whatever order built them. */
function normalisedTree(expr: FilterExpr): string {
  const flat = (e: FilterExpr): FilterExpr => {
    // The engine prepares a page-name pattern before it binds it, so two
    // patterns it prepares alike are one filter.
    if (e.type === 'Leaf' && e.primitive.type === 'PathGlob') return preparedPath(e.primitive) ?? e
    if (e.type === 'Leaf' && 'matcher' in e.primitive) {
      return leafOf({ ...e.primitive, matcher: flat(e.primitive.matcher) })
    }
    if (e.type === 'Leaf') return e
    if (e.type === 'Not') return { type: 'Not', child: flat(e.child) }
    const children = e.children
      .map(flat)
      .flatMap((c) => (c.type === e.type ? (c as { children: FilterExpr[] }).children : [c]))
      .toSorted((a, b) => canonical(a).localeCompare(canonical(b)))
    return children.length === 1 ? (children[0] as FilterExpr) : { type: e.type, children }
  }
  return canonical(flat(expr))
}

/** The search-syntax words of `expr`, an OR inside an AND and a group under a NOT parenthesised; `null` for what the syntax cannot say. */
function exprWords(expr: FilterExpr): string | null {
  if (expr.type === 'Leaf') {
    const words = leafWords(expr.primitive)
    return words.length > 0 ? words.join(' ') : null
  }
  if (expr.type === 'Not') return notWords(expr.child)
  if (expr.children.length === 0) return null
  const parts: string[] = []
  for (const child of expr.children) {
    const words = exprWords(child)
    if (words === null) return null
    const joinsOr = expr.type === 'And' && child.type === 'Or' && child.children.length > 1
    parts.push(joinsOr ? `(${words})` : words)
  }
  return parts.join(expr.type === 'And' ? ' ' : ' OR ')
}

function notWords(child: FilterExpr): string | null {
  if (child.type === 'Leaf') {
    const [only, ...rest] = leafWords(child.primitive)
    if (only === undefined) return null
    if (child.primitive.type === 'Tag') return `not-tag:${only}`
    return rest.length === 0 ? `NOT ${only}` : `NOT (${[only, ...rest].join(' ')})`
  }
  const words = exprWords(child)
  if (words === null) return null
  const group = child.type !== 'Not' && child.children.length > 1
  return `NOT ${group ? `(${words})` : words}`
}

/** `words`, then the conditions of `filter`, each in parentheses where its `OR` would take in the other. */
function textWithWords(words: string, filter: FilterExpr): string | null {
  if (filter.type === 'And' && filter.children.length === 0) return words
  const conditionWords = exprWords({ type: 'And', children: [filter] })
  if (conditionWords === null) return null
  return `${tokenize(words, true).some(isOrWord) ? `(${words})` : words} ${conditionWords}`
}

/**
 * The search-syntax text of `filter` and the full-text words beside it, or
 * `null` when the syntax cannot hold them: a `v2:` payload then holds the
 * filter, and nothing holds the words. The conditions are written node by node
 * and the text kept only when the block would read back the same words and the
 * same tree of the same leaves, so what the syntax cannot say (a value
 * the reader would retype, a word that reads as a filter, text the older reader
 * would claim) is never saved as a text that means something else. A tag is its
 * chip, which follows a rename as the payload's id does.
 */
export function filterToQueryText(filter: FilterExpr, fulltext = ''): string | null {
  const words = fulltext.trim()
  const text = words === '' ? exprWords(filter) : textWithWords(words, filter)
  if (text === null || isLegacyQueryText(text)) return null
  const read = compileQueryTextWithTags(text, [], null, new Map([['', THIS_PAGE]]))
  return read.ok &&
    read.fulltext === words &&
    normalisedTree(read.filter) === normalisedTree(filter)
    ? text
    : null
}
