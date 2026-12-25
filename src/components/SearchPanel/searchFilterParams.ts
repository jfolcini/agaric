/**
 * searchFilterParams — the IPC filter-param bundle SearchPanel hands to
 * `searchBlocks`.
 *
 * Extracted from `SearchPanel.tsx` so the AST→IPC
 * projection lives next to the other search-query plumbing instead of
 * inline in the orchestrator. Pure (no React).
 *
 * `astFilterParams(projection, tagIds)` returns the
 * AST-projected bundle used in BOTH search modes. The
 * shape is accepted by `searchBlocks` as `Partial<…>` extension fields
 * (each entry is `T | undefined`).
 */
import type { FilterExpr, LastEditedSpec } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import type { AstFilterProjection, FilterNode, SearchQueryAST } from '@/lib/search-query'
import {
  compileFilterTree,
  type PageIds,
  type TagCondition,
} from '@/lib/search-query/compile-filter'

/**
 * Matches-nothing sentinel for unresolvable tag names.
 *
 * When the query names tags but resolution settled with fewer ids than
 * names (typo'd / nonexistent tag), the tag constraint must NOT be
 * silently dropped — `tagIds: undefined` would mean "no tag filter" and
 * return every FTS match while the tag chip renders as active. Instead
 * the bundle carries this sentinel id: real tag ids are ULIDs, so it can
 * never collide, and the backend tag filter (ALL semantics — see
 * `add_tags_all` in `src-tauri/agaric-store/src/fts/search.rs`) matches no rows for
 * an unknown id, yielding the correct empty result.
 */
export const UNRESOLVED_TAG_SENTINEL = '__unresolved-tag__'

export interface SearchFilterParams {
  tagIds?: string[] | undefined
  tagsMatchInlineAndInherited?: boolean | undefined
  tagAnyOf?: string[][] | undefined
  excludedTagIds?: string[] | undefined
  includePageGlobs?: string[] | undefined
  excludePageGlobs?: string[] | undefined
  stateFilter?: string[] | undefined
  priorityFilter?: string[] | undefined
  excludedStateFilter?: string[] | undefined
  excludedPriorityFilter?: string[] | undefined
  dueFilter?:
    | { kind: 'named'; name: string }
    | { kind: 'op'; op: '<' | '<=' | '=' | '>=' | '>'; date: string }
    | null
  scheduledFilter?:
    | { kind: 'named'; name: string }
    | { kind: 'op'; op: '<' | '<=' | '=' | '>=' | '>'; date: string }
    | null
  lastEdited?: LastEditedSpec | undefined
  propertyFilters?: { key: string; value: string }[] | undefined
  excludedPropertyFilters?: { key: string; value: string }[] | undefined
  /** The filters of a query sent as a tree (`searchTree`), in place of every field above. */
  filterExpr?: FilterExpr | undefined
}

/**
 * The bundle for a query sent as a tree (`searchTree`): the tree as one
 * `filterExpr`, each tag as `byName` resolved it. A name no tag holds is an
 * empty `Or`, matching nothing in its own branch only, as the sentinel does for
 * a flat query; so is a page title `pages` lacks.
 */
export function treeFilterParams(
  ast: SearchQueryAST & { expr: FilterNode },
  byName: ReadonlyMap<string, string | string[] | null>,
  pages: PageIds = new Map(),
): SearchFilterParams {
  try {
    const tagCondition: TagCondition = (token) => {
      // `not-tag:` excludes what `tag:` keeps, never what a block inherits.
      const type = token.kind === 'under' ? 'TagUnder' : 'Tag'
      const resolved = byName.get(token.value.normalize('NFC').toLowerCase()) ?? []
      const ids = typeof resolved === 'string' ? [resolved] : resolved
      const leaves = ids.map((tag): FilterExpr => ({ type: 'Leaf', primitive: { type, tag } }))
      return leaves.length === 1 ? (leaves[0] as FilterExpr) : { type: 'Or', children: leaves }
    }
    return { filterExpr: compileFilterTree(ast, tagCondition, new Date(), pages) }
  } catch (err) {
    // A page glob the parser let through but cannot be prepared: run nothing.
    logger.warn('SearchPanel', 'could not compile the query', undefined, err)
    return { filterExpr: { type: 'Or', children: [] } }
  }
}

export function astFilterParams(
  projection: AstFilterProjection,
  tagIds: string[],
  tagAnyOf: string[][] = [],
  /** The ids `not-tag:` names resolved to; a name no tag holds excludes nothing. */
  excludedTagIds: string[] = [],
): SearchFilterParams {
  // The search surface emits its IPC bundle directly from the
  // parsed `AstFilterProjection`. A round-trip through the canonical
  // `FilterPredicate` model and back would be the identity for every
  // projection the parser produces. The
  // `astFilterParams canonical-adapter parity` suite still pins the emitted
  // byte shape against the direct mapping.
  // `useTagResolution` yields exactly one settled entry per input
  // name, an id or a group of the tags nested under it, so fewer of them than
  // names means at least one name is definitively unresolved (callers hold the search while resolution is pending).
  // Project the matches-nothing sentinel instead of dropping the filter.
  // The unresolved-tag check uses the canonical-projected `tagNames`, which is
  // identical to the input (`tag` predicates round-trip losslessly).
  const hasUnresolvedTag = projection.tagNames.length > tagIds.length + tagAnyOf.length
  return {
    tagIds: hasUnresolvedTag ? [UNRESOLVED_TAG_SENTINEL] : tagIds.length === 0 ? undefined : tagIds,
    tagAnyOf: tagAnyOf.length === 0 ? undefined : tagAnyOf,
    excludedTagIds: excludedTagIds.length === 0 ? undefined : excludedTagIds,
    tagsMatchInlineAndInherited: projection.tagsMatchInlineAndInherited || undefined,
    includePageGlobs:
      projection.includePageGlobs.length === 0 ? undefined : projection.includePageGlobs,
    excludePageGlobs:
      projection.excludePageGlobs.length === 0 ? undefined : projection.excludePageGlobs,
    stateFilter: projection.stateFilter.length === 0 ? undefined : projection.stateFilter,
    priorityFilter: projection.priorityFilter.length === 0 ? undefined : projection.priorityFilter,
    excludedStateFilter:
      projection.excludedStateFilter.length === 0 ? undefined : projection.excludedStateFilter,
    excludedPriorityFilter:
      projection.excludedPriorityFilter.length === 0
        ? undefined
        : projection.excludedPriorityFilter,
    dueFilter: projection.dueFilter,
    scheduledFilter: projection.scheduledFilter,
    lastEdited: projection.lastEdited ?? undefined,
    propertyFilters:
      projection.propertyFilters.length === 0 ? undefined : projection.propertyFilters,
    excludedPropertyFilters:
      projection.excludedPropertyFilters.length === 0
        ? undefined
        : projection.excludedPropertyFilters,
  }
}
