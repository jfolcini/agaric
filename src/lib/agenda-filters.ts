/**
 * Pure filter execution engine for the agenda view.
 *
 * Evaluates AgendaFilter[] against the backend, returning matching blocks.
 * Extracted from AgendaView.tsx — no React dependencies.
 *
 * When the user has at least one filter active, dispatch ONE
 * `filtered_blocks_query` IPC that AND-intersects every dimension in SQL.
 * The previous implementation fanned out one IPC per dimension (each
 * capped at 200 rows by `PageRequest::new`) and intersected the result
 * sets in JS — any AND-set member outside the top-200 of any sub-query
 * was silently dropped before the intersection ran. The composed id-set
 * shape on the backend evaluates the full predicate set in a single SQL
 * round-trip with cursor-paginated, correctness-preserving output.
 */

import { unwrap } from '@/lib/app-error'
import type { BlockRow, PageResponse, PropertyFilter, TagFilterExpr } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { PAGINATION_LIMIT } from '@/lib/constants'
import { formatDate, getDateRangeForFilter } from '@/lib/date-utils'
import type { AgendaFilter } from '@/lib/filter-dimension-metadata'
import { paginationLimit, type SafeLimit } from '@/lib/safe-limit'
import { requireActiveScope } from '@/lib/space-scope'
import { isClosedTaskState, TASK_STATES } from '@/lib/task-states'
import { loadTemplatePageIds } from '@/lib/template-utils'

/**
 * Per-page limit for agenda queries — pinned to `PageRequest::new`'s
 * `MAX_PAGE_SIZE = 200` (a larger limit is a loud
 * `AppError::Validation`). Used for both the no-filter default
 * branch (queryByProperty / listUndatedTasks) and the active-filter
 * `filtered_blocks_query` call.
 */
export const AGENDA_QUERY_LIMIT: SafeLimit = paginationLimit(200)

/** #5415 — with no active space there is nothing to list; never dispatch. */
const EMPTY_RESULT: ExecuteFiltersResult = { blocks: [], hasMore: false, cursor: null }

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ExecuteFiltersResult {
  blocks: BlockRow[]
  hasMore: boolean
  cursor: string | null
  /**
   * The `today` used for date-preset translation on the active-filter
   * path. Callers must thread it back into `loadMoreAgendaFilters` so a
   * page fetched after midnight continues page 1's predicate instead of
   * recomputing a different one. Unset on the no-filter path
   * (its queries carry no date predicates).
   */
  today?: Date
}

// ---------------------------------------------------------------------------
// No-filter pagination
// ---------------------------------------------------------------------------

/**
 * Composite cursor state for the unfiltered agenda. One entry per
 * source query; a key that is ABSENT means the source is exhausted, a
 * `null` value means "fetch the first page", a string is the source's
 * own backend keyset cursor.
 *
 * The previous implementation walked all three sources to exhaustion
 * (`paginateAll`) and returned `hasMore: false`, after which the view
 * layer sliced to 200 rows — with >200 items the surplus was silently
 * dropped (merge order preferentially dropped scheduled-only and
 * undated blocks) and the full IPC cost was paid anyway. Windowed
 * fetches keep each call bounded at one page per source and surface
 * the remainder through `hasMore` + this composite cursor.
 */
interface UnfilteredCursorState {
  due?: string | null | undefined
  scheduled?: string | null | undefined
  undated?: string | null | undefined
}

/** Namespace prefix so the composite cursor can never be confused with a
 *  backend keyset cursor. */
const UNFILTERED_CURSOR_PREFIX = 'agenda-unfiltered:'

function encodeUnfilteredCursor(state: UnfilteredCursorState): string | null {
  if (state.due === undefined && state.scheduled === undefined && state.undated === undefined) {
    return null
  }
  return UNFILTERED_CURSOR_PREFIX + JSON.stringify(state)
}

/**
 * `undefined` (absent → source exhausted) or a backend keyset cursor string.
 * `encodeUnfilteredCursor` never writes a `null` field: only page 1 starts
 * from one.
 */
function isValidCursorField(value: unknown): value is string | undefined {
  return value === undefined || typeof value === 'string'
}

/**
 * Decode the composite cursor minted by `encodeUnfilteredCursor`. The
 * previous `parsed as UnfilteredCursorState` only checked that `parsed` was
 * *an* object, not that `due`/`scheduled`/`undated` were actually
 * `string | null | undefined`; a wrong-typed field would otherwise flow into
 * `queryByProperty({ cursor: state.due ?? undefined, ... })` as if it were a
 * valid backend cursor. Read the whole cursor as exhausted (`{}`, same as
 * the foreign-cursor / bad-JSON paths) rather than trust a wrong-typed field.
 */
function decodeUnfilteredCursor(cursor: string): UnfilteredCursorState {
  if (!cursor.startsWith(UNFILTERED_CURSOR_PREFIX)) return {}
  try {
    // A JSON primitive reads as all fields absent, and `null` throws into the
    // catch: either way, every source counts as exhausted.
    const parsed: unknown = JSON.parse(cursor.slice(UNFILTERED_CURSOR_PREFIX.length))
    const { due, scheduled, undated } = parsed as Record<string, unknown>
    if (
      !isValidCursorField(due) ||
      !isValidCursorField(scheduled) ||
      !isValidCursorField(undated)
    ) {
      return {}
    }
    return { due, scheduled, undated }
  } catch {
    return {}
  }
}

/** The Agenda leaves out a line without words, as the day's *Tasks* do, and a template's blocks. */
function isListed(block: BlockRow, templates: ReadonlySet<string>): boolean {
  return Boolean(block.content?.trim()) && !templates.has(block.page_id ?? '')
}

/**
 * Fetch ONE window of the unfiltered agenda: one page per non-exhausted
 * source (due_date / scheduled_date / undated tasks), merged and
 * deduplicated by block id, less what `isListed` leaves out. `hasMore` is true
 * while any source has more pages; the composite cursor records where each
 * source resumes. A window of which no row is left is passed over, for the
 * reason {@link fetchFilteredBlocksWindow} gives.
 */
async function fetchUnfilteredAgendaPage(
  state: UnfilteredCursorState,
  spaceId: string,
  templatePageIds = loadTemplatePageIds(spaceId),
): Promise<ExecuteFiltersResult> {
  const [templates, dueResp, schedResp, undatedResp] = await Promise.all([
    templatePageIds,
    state.due !== undefined
      ? commands
          .queryByProperty(
            {
              key: 'due_date',
              valueText: null,
              valueDate: null,
              operator: null,
              cursor: state.due ?? null,
              limit: AGENDA_QUERY_LIMIT,
              excludeParentId: null,
              contentNonEmpty: null,
              blockType: null,
              valueTextIn: null,
              valueDateRange: null,
              excludeTodoStates: null,
            },
            requireActiveScope(spaceId),
          )
          .then(unwrap)
      : Promise.resolve<PageResponse<BlockRow> | null>(null),
    state.scheduled !== undefined
      ? commands
          .queryByProperty(
            {
              key: 'scheduled_date',
              valueText: null,
              valueDate: null,
              operator: null,
              cursor: state.scheduled ?? null,
              limit: AGENDA_QUERY_LIMIT,
              excludeParentId: null,
              contentNonEmpty: null,
              blockType: null,
              valueTextIn: null,
              valueDateRange: null,
              excludeTodoStates: null,
            },
            requireActiveScope(spaceId),
          )
          .then(unwrap)
      : Promise.resolve<PageResponse<BlockRow> | null>(null),
    state.undated !== undefined
      ? commands
          .listUndatedTasks(state.undated ?? null, AGENDA_QUERY_LIMIT, requireActiveScope(spaceId))
          .then(unwrap)
      : Promise.resolve<PageResponse<BlockRow> | null>(null),
  ])

  const items = [dueResp, schedResp, undatedResp].flatMap((resp) => resp?.items ?? [])
  const merged = [...new Map(items.map((b) => [b.id, b])).values()]

  const next: UnfilteredCursorState = {}
  if (dueResp?.has_more && dueResp.next_cursor !== null) next.due = dueResp.next_cursor
  if (schedResp?.has_more && schedResp.next_cursor !== null) {
    next.scheduled = schedResp.next_cursor
  }
  if (undatedResp?.has_more && undatedResp.next_cursor !== null) {
    next.undated = undatedResp.next_cursor
  }
  const cursor = encodeUnfilteredCursor(next)
  const blocks = merged.filter((b) => isListed(b, templates))
  if (blocks.length === 0 && cursor !== null) {
    return fetchUnfilteredAgendaPage(next, spaceId, templatePageIds)
  }
  return { blocks, hasMore: cursor !== null, cursor }
}

/**
 * Fetch the next window of the no-filter agenda from a composite cursor
 * minted by `executeAgendaFilters`' empty-filter branch. Sources
 * already exhausted are skipped; the rest resume from their own keyset
 * cursors. Callers should dedupe against already-rendered blocks (a
 * block with both dates can surface from two sources in different
 * windows).
 */
export async function loadMoreUnfilteredAgenda(
  cursor: string,
  spaceId: string | null,
): Promise<ExecuteFiltersResult> {
  if (spaceId == null) return EMPTY_RESULT
  return fetchUnfilteredAgendaPage(decodeUnfilteredCursor(cursor), spaceId)
}

// ---------------------------------------------------------------------------
// Helpers — map filter UI values to date-utils presets
// ---------------------------------------------------------------------------

/** Map a due/scheduled date filter value to a date-utils preset string. */
export function toFutureDatePreset(value: string): string | null {
  switch (value) {
    case 'Today': {
      return 'today'
    }
    case 'This week': {
      return 'this-week'
    }
    case 'This month': {
      return 'this-month'
    }
    case 'Next 7 days': {
      return 'next-7-days'
    }
    case 'Next 14 days': {
      return 'next-14-days'
    }
    case 'Next 30 days': {
      return 'next-30-days'
    }
    default: {
      return null
    }
  }
}

/** Map a completed/created date filter value to a date-utils preset string. */
export function toPastDatePreset(value: string): string | null {
  switch (value) {
    case 'Today': {
      return 'today'
    }
    case 'This week': {
      return 'this-week'
    }
    case 'This month': {
      return 'this-month'
    }
    case 'Last 7 days': {
      return 'last-7-days'
    }
    case 'Last 30 days': {
      return 'last-30-days'
    }
    default: {
      return null
    }
  }
}

// ---------------------------------------------------------------------------
// Filter translation — AgendaFilter[] → filtered_blocks_query inputs
// ---------------------------------------------------------------------------

/**
 * Convert an inclusive `{start, end}` range into the half-open
 * `[start, endExclusive)` form expected by `valueDateRange` /
 * `value_date_range` on the backend (mirror of the previous inline
 * conversion in `queryPropertyDateDimension`).
 */
function toHalfOpenRange(range: { start: string; end: string }): [string, string] {
  const endExclusiveDate = new Date(`${range.end}T00:00:00`)
  endExclusiveDate.setDate(endExclusiveDate.getDate() + 1)
  return [range.start, formatDate(endExclusiveDate)]
}

/**
 * Client-side residual predicate applied to every page returned by
 * `filtered_blocks_query`. Used only where a within-dimension OR cannot
 * ride the backend's AND-only composed id-set shape (Overdue
 * combined with other date presets). Pages may shrink after filtering;
 * `hasMore` / `cursor` stay valid because the backend keyset walks the
 * SQL superset.
 */
type BlockPostFilter = (block: BlockRow) => boolean

/**
 * The three mutually-exclusive value slots of `PropertyFilter`, all empty.
 * Every filter below sets at most one of them, and the generated type
 * requires all three to be spelled.
 */
const NO_VALUE = { valueText: null, valueDate: null, valueDateRange: null } as const

/** Output of {@link translateFilters}: the IPC payload + residual predicates. */
interface TranslatedFilters {
  propertyFilters: PropertyFilter[]
  postFilters: BlockPostFilter[]
  tagValues: string[]
}

/** Union (min-start / max-end) of inclusive `{start, end}` date ranges.
 *
 * Exact for the agenda presets: every future preset (Today / This week /
 * This month / Next N days) and every past preset (Today / This week /
 * This month / Last N days) covers today, so any subset overlaps at
 * today and its union is the single span `[min(start), max(end)]`.
 */
export function unionRanges(
  ranges: Array<{ start: string; end: string }>,
): { start: string; end: string } | null {
  const first = ranges[0]
  if (!first) return null
  let { start, end } = first
  for (const r of ranges) {
    if (r.start < start) start = r.start
    if (r.end > end) end = r.end
  }
  return { start, end }
}

/**
 * Translate ALL selected values of one future-date dimension (dueDate /
 * scheduledDate) into property filters with OR-within-the-dimension
 * semantics.
 *
 * The previous per-value translation pushed one AND filter per selected
 * checkbox, so `Today + Overdue` emitted `due_date = today AND
 * due_date < today` — provably empty — and `Today + This week`
 * silently collapsed to `Today`.
 *
 * - Range presets union into ONE span filter (exact: every preset
 *   contains today, see {@link unionRanges}).
 * - `Overdue` alone is `column < today AND todo_state != ?`, once per
 *   closed state ({@link isClosedTaskState}).
 * - `Overdue` + range presets: SQL fetches the superset
 *   `column < endExclusive` (every overdue date < today ≤ endExclusive);
 *   the residual `column >= start OR (todo_state IS NOT NULL AND
 *   it is not closed)` is applied client-side per page via a
 *   {@link BlockPostFilter} because the backend cannot OR across
 *   columns. The explicit NOT-NULL arm mirrors the backend's reserved-
 *   column shape (`AND b.todo_state IS NOT NULL AND b.todo_state != ?`)
 *   so the union reproduces single-select Overdue EXACTLY — a bare
 *   `!isClosedTaskState` would admit NULL-state blocks dated before the
 *   range start that Overdue-alone excludes.
 */
function appendFutureDateDimension(
  values: string[],
  columnKey: 'due_date' | 'scheduled_date',
  today: Date,
  out: TranslatedFilters,
): void {
  const todayStr = formatDate(today)
  const hasOverdue = values.includes('Overdue')
  const ranges: Array<{ start: string; end: string }> = []
  for (const value of values) {
    const preset = toFutureDatePreset(value)
    const range = preset ? getDateRangeForFilter(preset, today) : null
    if (range) ranges.push(range)
  }
  const span = unionRanges(ranges)

  if (!span) {
    if (hasOverdue) {
      // Overdue alone — legacy encoding (excluding null-column blocks is
      // implicit: the backend adds `b.<col> IS NOT NULL` automatically).
      out.propertyFilters.push({
        ...NO_VALUE,
        key: columnKey,
        operator: 'lt',
        valueDate: todayStr,
      })
      for (const state of TASK_STATES.filter(isClosedTaskState)) {
        out.propertyFilters.push({
          ...NO_VALUE,
          key: 'todo_state',
          operator: 'neq',
          valueText: state,
        })
      }
    }
    return
  }

  if (!hasOverdue) {
    if (span.start === span.end) {
      out.propertyFilters.push({
        ...NO_VALUE,
        key: columnKey,
        operator: 'eq',
        valueDate: span.start,
      })
    } else {
      out.propertyFilters.push({
        ...NO_VALUE,
        key: columnKey,
        valueDateRange: toHalfOpenRange(span),
      })
    }
    return
  }

  // Overdue OR [span.start, span.end]: superset in SQL, residual in JS.
  const [, endExclusive] = toHalfOpenRange(span)
  out.propertyFilters.push({ ...NO_VALUE, key: columnKey, operator: 'lt', valueDate: endExclusive })
  const start = span.start
  out.postFilters.push((block) => {
    const col = columnKey === 'due_date' ? block.due_date : block.scheduled_date
    if (col === null) return false
    // NULL todo_state fails the Overdue arm (mirrors the backend's
    // `b.todo_state IS NOT NULL AND b.todo_state != ?` shape) but
    // can still match the range arm.
    return col >= start || (block.todo_state !== null && !isClosedTaskState(block.todo_state))
  })
}

/**
 * Translate ALL selected values of one past-date dimension
 * (completedDate / createdDate) into a single property filter whose
 * half-open `valueDateRange` is the union of the selected presets
 * (OR within the dimension; exact, see {@link unionRanges}).
 */
function appendPastDateDimension(
  values: string[],
  propertyKey: 'completed_at' | 'created_at',
  today: Date,
  out: TranslatedFilters,
): void {
  const ranges: Array<{ start: string; end: string }> = []
  for (const value of values) {
    const preset = toPastDatePreset(value)
    const range = preset ? getDateRangeForFilter(preset, today) : null
    if (range) ranges.push(range)
  }
  const span = unionRanges(ranges)
  if (!span) return
  out.propertyFilters.push({ ...NO_VALUE, key: propertyKey, valueDateRange: toHalfOpenRange(span) })
}

/**
 * Translate the custom `property` dimension values (e.g. `assignee` or
 * `assignee:Alice`) with OR semantics for values sharing a key:
 * same-key valued entries collapse into one `valueTextIn` filter, and a
 * bare key (is-set) subsumes any valued entries for that key. Distinct
 * keys still AND together — OR across different property keys is not
 * expressible in the composed id-set shape.
 */
function appendCustomPropertyDimension(values: string[], out: TranslatedFilters): void {
  const byKey = new Map<string, readonly [string, ...string[]] | 'is-set'>()
  for (const value of values) {
    const colonIdx = value.indexOf(':')
    if (colonIdx <= 0) {
      byKey.set(value, 'is-set')
      continue
    }
    const key = value.slice(0, colonIdx)
    const text = value.slice(colonIdx + 1)
    const texts = byKey.get(key)
    if (texts === undefined) byKey.set(key, [text])
    else if (texts !== 'is-set') byKey.set(key, [...texts, text])
  }
  for (const [key, texts] of byKey) {
    if (texts === 'is-set') {
      out.propertyFilters.push({ ...NO_VALUE, key })
    } else if (texts.length === 1) {
      out.propertyFilters.push({ ...NO_VALUE, key, operator: 'eq', valueText: texts[0] })
    } else {
      out.propertyFilters.push({ ...NO_VALUE, key, operator: 'eq', valueTextIn: [...texts] })
    }
  }
}

/**
 * Translate every non-tag dimension into the `filtered_blocks_query`
 * property-filter payload plus any client-side residual predicates, and
 * collect the tag values for `resolveTagFilters`.
 * Values WITHIN a dimension OR together; dimensions AND together.
 */
function translateFilters(filters: AgendaFilter[], today: Date): TranslatedFilters {
  const out: TranslatedFilters = { propertyFilters: [], postFilters: [], tagValues: [] }
  for (const filter of filters) {
    switch (filter.dimension) {
      case 'status': {
        if (filter.values.length > 0) {
          out.propertyFilters.push({
            ...NO_VALUE,
            key: 'todo_state',
            operator: 'eq',
            valueTextIn: filter.values,
          })
        }
        break
      }
      case 'priority': {
        if (filter.values.length > 0) {
          out.propertyFilters.push({
            ...NO_VALUE,
            key: 'priority',
            operator: 'eq',
            valueTextIn: filter.values,
          })
        }
        break
      }
      case 'dueDate': {
        appendFutureDateDimension(filter.values, 'due_date', today, out)
        break
      }
      case 'scheduledDate': {
        appendFutureDateDimension(filter.values, 'scheduled_date', today, out)
        break
      }
      case 'completedDate': {
        appendPastDateDimension(filter.values, 'completed_at', today, out)
        break
      }
      case 'createdDate': {
        appendPastDateDimension(filter.values, 'created_at', today, out)
        break
      }
      case 'property': {
        appendCustomPropertyDimension(filter.values, out)
        break
      }
      case 'tag': {
        // Resolved by `resolveTagFilters`: names → tag_ids is a `listTagsByPrefix` round-trip per value.
        out.tagValues.push(...filter.values)
        break
      }
    }
  }
  return out
}

/** Apply every residual predicate (AND across dimensions) to a result page. */
function applyPostFilters(blocks: BlockRow[], postFilters: BlockPostFilter[]): BlockRow[] {
  return blocks.filter((block) => postFilters.every((predicate) => predicate(block)))
}

/**
 * Dispatch ONE logical page of `filtered_blocks_query`, applying the
 * residual post-filters and `isListed`, and advancing past backend pages of
 * which no row is left. While `readsOn()`, the next page joins this one.
 *
 * Without the walk, a page fully consumed by the residual would return
 * `blocks: []` with `hasMore: true` — on page 1 AgendaResults renders
 * the "no matching tasks" empty state WITHOUT a LoadMoreButton (the
 * button only renders alongside results), permanently hiding the
 * matching rows on later pages; mid-run, a load-more click would
 * appear to do nothing.
 *
 * Terminates: every iteration either returns or advances the backend
 * keyset cursor by a full page (`next_cursor` comes from a non-empty
 * raw page whenever `has_more` is true).
 */
async function fetchFilteredBlocksWindow(
  propertyFilters: PropertyFilter[],
  tagFilters: TagFilterExpr | undefined,
  postFilters: BlockPostFilter[],
  spaceId: string,
  initialCursor?: string,
  readsOn?: () => boolean,
): Promise<{ blocks: BlockRow[]; hasMore: boolean; cursor: string | null }> {
  // Read beside the first page, so the list does not wait for it.
  const templatePageIds = loadTemplatePageIds(spaceId)
  const blocks: BlockRow[] = []
  let cursor = initialCursor
  for (;;) {
    const [templates, resp] = await Promise.all([
      templatePageIds,
      commands
        .filteredBlocksQuery(
          propertyFilters,
          tagFilters ?? null,
          null,
          requireActiveScope(spaceId),
          cursor ?? null,
          AGENDA_QUERY_LIMIT,
        )
        .then(unwrap),
    ])
    blocks.push(
      ...applyPostFilters(resp.items, postFilters).filter((block) => isListed(block, templates)),
    )
    const enough = blocks.length > 0 && !readsOn?.()
    if (enough || !resp.has_more || resp.next_cursor === null) {
      return { blocks, hasMore: resp.has_more, cursor: resp.next_cursor }
    }
    cursor = resp.next_cursor
  }
}

/**
 * Sentinel returned by {@link resolveTagFilters} when the tag dimension
 * HAD values but none of them resolved to a real tag. The dimension is
 * then unsatisfiable: since dimensions AND together, the whole query must
 * collapse to the empty set rather than dropping the tag constraint.
 * It cannot be expressed as a backend payload — an empty
 * `tagIds: []` is treated as "no tag filter" server-side
 * (`filtered_blocks_query` only builds a predicate when `tag_ids` is
 * non-empty), which would WIDEN the result. Callers must short-circuit.
 */
export const TAG_FILTER_UNSATISFIABLE = Symbol('tag-filter-unsatisfiable')

/**
 * Resolve every `tag` dimension in the filter list into a single
 * `TagFilterExpr` payload. One `listTagsByPrefix` IPC per
 * distinct prefix, scoped to `spaceId` like the `filtered_blocks_query` it
 * feeds: a name used in two spaces is two tags, and the other space's tag
 * matches nothing in this one.
 *
 * Three outcomes (the empty-input case and the all-unresolved case are
 * distinct):
 * - `undefined` — no `tag` dimension / no values: contributes no
 *   constraint, other dimensions stand alone.
 * - {@link TAG_FILTER_UNSATISFIABLE} — values were present but NONE
 *   resolved: the tag dimension matches nothing, so the cross-dimension
 *   AND must collapse to empty. Returning `undefined` here would silently
 *   drop the tag constraint and widen the result to a superset.
 * - `TagFilterExpr` — at least one value resolved.
 */
async function resolveTagFilters(
  tagValues: string[],
  spaceId: string,
): Promise<TagFilterExpr | typeof TAG_FILTER_UNSATISFIABLE | undefined> {
  if (tagValues.length === 0) return undefined

  const tagIds: string[] = []
  for (const value of tagValues) {
    const candidates = unwrap(
      await commands.listTagsByPrefix(value, PAGINATION_LIMIT, requireActiveScope(spaceId)),
    )
    const match = candidates.find((t) => t.name.toLowerCase() === value.toLowerCase())
    if (match) tagIds.push(match.tag_id)
  }
  // Values were present but none resolved → unsatisfiable, not "no tag
  // filter". Collapse the cross-dimension AND to empty.
  if (tagIds.length === 0) return TAG_FILTER_UNSATISFIABLE
  // Multiple tag values within a single tag dimension union (legacy
  // `queryTag` Map-merge semantics). `filtered_blocks_query` honours
  // this with `mode: 'or'` across `tag_ids`.
  return { tagIds, mode: 'or' }
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

/**
 * Whether a State filter leaves only open tasks. Those are read to the end: a
 * window of them, in the order they were made, can hide the most overdue one.
 * Finished tasks can be thousands, so a list with them keeps its pages.
 */
function asksForOpenTasksOnly(filters: AgendaFilter[]): boolean {
  return filters.some(
    ({ dimension, values }) =>
      dimension === 'status' && values.length > 0 && !values.some(isClosedTaskState),
  )
}

/**
 * Execute agenda filters against the backend.
 *
 * - Empty filter list → default unfiltered: all blocks with due_date /
 *   scheduled_date, plus undated tasks. ONE windowed page per source
 * — the remainder is surfaced via `hasMore` + a composite
 *   cursor consumed by `loadMoreUnfilteredAgenda`.
 * - Non-empty → ONE `filtered_blocks_query` IPC. Property filters AND
 *   together server-side; values WITHIN a dimension
 *   OR together; tag filters union via `mode: 'or'` across
 *   resolved tag IDs. A list of open tasks only is read to its end.
 *
 * `signal` stops that read once its answer is no longer wanted.
 *
 * `spaceId` — the active space every dispatched IPC is scoped to; `null`
 * (store not hydrated) returns an empty result without dispatching.
 */
export async function executeAgendaFilters(
  filters: AgendaFilter[],
  spaceId: string | null,
  signal?: AbortSignal,
): Promise<ExecuteFiltersResult> {
  if (spaceId == null) return EMPTY_RESULT

  if (filters.length === 0) {
    // Default: blocks with due_date or scheduled_date, plus undated
    // tasks. One windowed page per source; `null` = first page.
    return fetchUnfilteredAgendaPage({ due: null, scheduled: null, undated: null }, spaceId)
  }

  // ── Active-filter path: translate every dimension into the single
  //    `filtered_blocks_query` IPC. AND-intersection across dimensions
  //    happens server-side; OR within a dimension is encoded via
  //    valueTextIn / range-union (+ residual post-filters for
  //    Overdue-with-range combos).
  const today = new Date()
  const { propertyFilters, postFilters, tagValues } = translateFilters(filters, today)
  const tagFilters = await resolveTagFilters(tagValues, spaceId)

  // A tag dimension whose values ALL failed to resolve is unsatisfiable;
  // because dimensions AND together, the whole query is empty — even if
  // other dimensions (e.g. a status filter) survive. Short-circuit here
  // instead of dropping the tag constraint, which would widen the result
  // to the OTHER-dimensions superset.
  if (tagFilters === TAG_FILTER_UNSATISFIABLE) {
    return { blocks: [], hasMore: false, cursor: null, today }
  }

  // `filtered_blocks_query` rejects empty input. This can happen when
  // the only active dimensions resolve to nothing (e.g. unknown date
  // preset, status with `values: []`, tag with no matching prefix). The
  // legacy code returned an empty result set in that case; preserve
  // that shape rather than letting the backend Validation error bubble.
  if (propertyFilters.length === 0 && !tagFilters) {
    return { blocks: [], hasMore: false, cursor: null, today }
  }

  const toTheEnd = asksForOpenTasksOnly(filters)
  const window = await fetchFilteredBlocksWindow(
    propertyFilters,
    tagFilters,
    postFilters,
    spaceId,
    undefined,
    () => toTheEnd && !signal?.aborted,
  )
  return { ...window, today }
}

// ---------------------------------------------------------------------------
// Load-more for the active-filter branch
// ---------------------------------------------------------------------------

/**
 * Fetch the next page of an active-filter agenda by re-running the same
 * filter translation `executeAgendaFilters` used and passing the saved
 * `cursor` to `filtered_blocks_query`.
 *
 * The cursor must go back to the query that minted it: a
 * `filtered_blocks_query` cursor's `b.id` is meaningless in the
 * `query_by_property` keyset, so page 2 would silently return the wrong
 * result set (right shape, no AND-intersection of the active filters).
 *
 * Mirror semantics of `executeAgendaFilters`:
 * - Same `propertyFilters` / `tagFilters` translation per dimension.
 * - Same short-circuit when every dimension resolves to nothing.
 *
 * `today` — the reference date page 1's translation used
 * (`ExecuteFiltersResult.today`). Threading it through keeps every page
 * of one pagination run on the SAME date predicate; recomputing
 * `new Date()` here meant page 2 fetched after midnight silently used
 * a different predicate than page 1. Falls back to `new Date()` only
 * when the caller has no page-1 value.
 */
export async function loadMoreAgendaFilters(
  filters: AgendaFilter[],
  cursor: string,
  spaceId: string | null,
  today: Date = new Date(),
): Promise<ExecuteFiltersResult> {
  if (spaceId == null) return { ...EMPTY_RESULT, today }

  const { propertyFilters, postFilters, tagValues } = translateFilters(filters, today)
  const tagFilters = await resolveTagFilters(tagValues, spaceId)

  // Mirror `executeAgendaFilters`: an all-unresolved tag dimension is
  // unsatisfiable and collapses the cross-dimension AND to empty.
  if (tagFilters === TAG_FILTER_UNSATISFIABLE) {
    return { blocks: [], hasMore: false, cursor: null, today }
  }

  // Mirror `executeAgendaFilters`: short-circuit when every dimension
  // resolves to an empty payload, rather than letting the backend
  // Validation error bubble.
  if (propertyFilters.length === 0 && !tagFilters) {
    return { blocks: [], hasMore: false, cursor: null, today }
  }

  const window = await fetchFilteredBlocksWindow(
    propertyFilters,
    tagFilters,
    postFilters,
    spaceId,
    cursor,
  )
  return { ...window, today }
}
