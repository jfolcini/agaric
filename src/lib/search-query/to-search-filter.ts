/**
 * Project a parsed `SearchQueryAST` onto IPC-side
 * `SearchFilter` fields.
 *
 * The AST is the canonical model on the frontend; this adapter is the
 * single point where it crosses into the wire shape. Keep the
 * Projection small and additive — appends `state_filter`,
 * `priority_filter`, `due_filter`, `scheduled_filter`,
 * `property_filters`, `excluded_property_filters` to this same
 * adapter.
 *
 * Unknown / invalid tokens are intentionally dropped from the IPC
 * projection (they still render as red chips in the UI). The plan's
 * "Mixing `path:` and `not-path:`" edge case is handled by the
 * backend's SQL composition (both clauses AND-joined).
 *
 * Repeating `state:` / `priority:` tokens OR-fan-out (the
 * SQL emits `state IN (?, ?, ...)`); repeating `prop:` tokens
 * AND-fan-out (each becomes its own EXISTS sub-select).
 *
 * `not-state:` / `not-priority:` are now wired:
 * `excluded_state_filter` / `excluded_priority_filter` populate
 * dedicated `SearchFilter` fields, and the backend emits
 * `(col IS NULL OR col NOT IN (...))` — NULL-inclusive inversion so
 * blocks with no state aren't accidentally excluded from a "not DONE"
 * query. The `not-state:none` chip flips to `col IS NOT NULL`.
 */

import type { LastEditedSpec } from '@/lib/bindings'
import { splitTopLevelCommas } from '@/lib/search-query/glob-validate'
import type {
  DateFilterValue,
  FilterToken,
  SearchPropertyFilter,
  SearchQueryAST,
} from '@/lib/search-query/types'

/** A date the flat fields hold; a range goes out in the tree (`searchTree`). */
type FlatDate = Exclude<DateFilterValue, { kind: 'range' }>

export interface AstFilterProjection {
  tagNames: string[]
  /** An `under:` token is present: every tag name also matches inline and inherited tags. */
  tagsMatchInlineAndInherited: boolean
  /** `not-tag:` names: a block carrying one of them, or a tag nested under it, is dropped. */
  excludedTagNames: string[]
  includePageGlobs: string[]
  excludePageGlobs: string[]
  // Metadata filter projection.
  stateFilter: string[]
  priorityFilter: string[]
  // `not-state:` / `not-priority:` chips now project to
  // dedicated excluded fields so the backend can emit the proper
  // `(col IS NULL OR col NOT IN (...))` inversion.
  excludedStateFilter: string[]
  excludedPriorityFilter: string[]
  dueFilter: FlatDate | null
  scheduledFilter: FlatDate | null
  lastEdited: LastEditedSpec | null
  propertyFilters: SearchPropertyFilter[]
  excludedPropertyFilters: SearchPropertyFilter[]
}

/** A range has no flat field: `searchTree` sends its query as a tree. */
const flatDate = (value: DateFilterValue): FlatDate | null =>
  value.kind === 'range' ? null : value

export function astToFilterProjection(ast: SearchQueryAST): AstFilterProjection {
  const tagNames: string[] = []
  let tagsMatchInlineAndInherited = false
  const excludedTagNames: string[] = []
  const includePageGlobs: string[] = []
  const excludePageGlobs: string[] = []
  const stateFilter: string[] = []
  const priorityFilter: string[] = []
  const excludedStateFilter: string[] = []
  const excludedPriorityFilter: string[] = []
  let dueFilter: FlatDate | null = null
  let scheduledFilter: FlatDate | null = null
  let lastEdited: LastEditedSpec | null = null
  const propertyFilters: SearchPropertyFilter[] = []
  const excludedPropertyFilters: SearchPropertyFilter[] = []
  for (const f of ast.filters) {
    if (isTreeOnly(f)) continue
    switch (f.kind) {
      case 'under':
      case 'tag': {
        // NFC-normalise the tag name before it enters the
        // matching projection. The backend stores/indexes tag content
        // in NFC (see `src-tauri/agaric-store/src/fts/strip.rs` / `search.rs`), and
        // `useTagResolution` matches by lowercased name string, so a
        // decomposed query (e.g. `e`+U+0301) would never equal the
        // composed stored tag (U+00E9) without this. Normalise once,
        // here, so both `tag:` and bare-`#tag` tokens funnel through it.
        const tagValue = f.value.normalize('NFC')
        pushNew(tagNames, tagValue)
        if (f.kind === 'under') tagsMatchInlineAndInherited = true
        break
      }
      case 'notTag': {
        const tagValue = f.value.normalize('NFC')
        pushNew(excludedTagNames, tagValue)
        break
      }
      case 'pathInclude': {
        // Comma-separated values inside one path: token expand into
        // multiple include entries (the plan's "Multiple `path:`
        // tokens → equivalent to comma-separating them" rule).
        for (const v of splitCommas(f.value)) includePageGlobs.push(v)
        break
      }
      case 'pathExclude': {
        for (const v of splitCommas(f.value)) excludePageGlobs.push(v)
        break
      }
      case 'state': {
        pushNew(stateFilter, f.value)
        break
      }
      case 'notState': {
        // Project to `excluded_state_filter`; the backend
        // emits `(todo_state IS NULL OR todo_state NOT IN (...))`.
        pushNew(excludedStateFilter, f.value)
        break
      }
      case 'priority': {
        pushNew(priorityFilter, f.value)
        break
      }
      case 'notPriority': {
        // Symmetric to `notState`.
        pushNew(excludedPriorityFilter, f.value)
        break
      }
      case 'due': {
        // Last `due:` token wins (a future revision can collapse to a
        // composite predicate). Documented in docs/SEARCH.md.
        dueFilter = flatDate(f.value)
        break
      }
      case 'scheduled': {
        scheduledFilter = flatDate(f.value)
        break
      }
      case 'edited': {
        lastEdited = f.value
        break
      }
      case 'prop': {
        propertyFilters.push({ key: f.key, value: f.value })
        break
      }
      case 'notProp': {
        excludedPropertyFilters.push({ key: f.key, value: f.value })
        break
      }
      case 'invalid': {
        // Invalid tokens never reach the backend.
        break
      }
    }
  }
  return {
    tagNames,
    tagsMatchInlineAndInherited,
    excludedTagNames,
    includePageGlobs,
    excludePageGlobs,
    stateFilter,
    priorityFilter,
    excludedStateFilter,
    excludedPriorityFilter,
    dueFilter,
    scheduledFilter,
    lastEdited,
    propertyFilters,
    excludedPropertyFilters,
  }
}

const TREE_ONLY = [
  'created',
  'blockType',
  'notBlockType',
  'linksTo',
  'linkedFrom',
  'related',
] as const

/** Whether no flat field holds `token`: `searchTree` sends the query as a tree. */
const isTreeOnly = (
  token: FilterToken,
): token is Extract<FilterToken, { kind: (typeof TREE_ONLY)[number] }> =>
  (TREE_ONLY as readonly string[]).includes(token.kind)

function pushNew(values: string[], value: string): void {
  if (!values.includes(value)) values.push(value)
}

function splitCommas(value: string): string[] {
  // Top-level comma split — commas inside a `{...}` group belong to
  // brace alternatives and must not break the entry into separate globs.
  // Single-sourced from `splitTopLevelCommas` (the tested port of the Rust
  // `split_top_level_commas` helper) so the brace-depth guard can't drift
  // between the projection here and `prepareGlobs`; this wrapper only adds
  // the trim + drop-empties the projection wants.
  return splitTopLevelCommas(value)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
}
