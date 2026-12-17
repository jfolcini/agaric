/**
 * Pagination-limit constructors: a bad limit fails at the call site instead of
 * after an IPC round trip.
 *
 * The brand is a validated-constructor marker, not enforcement. The generated
 * `src/lib/bindings.ts` types every paginated `limit` as plain `number | null`,
 * and only a few `src/lib/ipc-helpers.ts` parameters take {@link SafeLimit}.
 * What catches a literal is `src/__tests__/limit-literal-guard.test.ts`; an
 * unbounded variable falls through to the backend's `AppError::Validation`.
 *
 * One unparameterised brand: it says "went through `safeLimit()`", the backend
 * enforces the numeric cap, and the per-IPC helpers below make call sites
 * self-documenting. The caps are mirrored here from the backend so a bump shows
 * up as a coordinated change:
 *
 *   - `listBlocks`              → 100  (`list_blocks_inner`)
 *   - `searchBlocks`            → 100  (`search_blocks_inner`; it
 *                                       hard-rejects `> MAX_SEARCH_RESULTS`
 *                                       even though `PageRequest::new` would
 *                                       accept up to 200)
 *   - `queryByProperty`,
 *     `listUnfinishedTasks`,
 *     `listUndatedTasks`,
 *     `listTagsByPrefix`,
 *     `listBacklinks` & friends → 200  (`PageRequest::new`)
 *   - `listProjectedAgenda`     → 500  (`list_projected_agenda_inner`)
 *   - `listQuarantinedSyncSlots` → 100 (`list_quarantined_sync_slots_inner`)
 *
 * IPCs that return a bounded set (no pagination) — e.g.
 * `listAllPagesInSpace`, `listAllTagsInSpace`, `countTrash`,
 * `loadPageSubtree` — take NO limit argument and are exempt.
 */

declare const SAFE_LIMIT: unique symbol

/**
 * A `number` proven to lie in `[1, cap]` against SOME per-IPC cap.
 * Constructed only via {@link safeLimit} (or its per-IPC helpers).
 */
export type SafeLimit = number & {
  readonly [SAFE_LIMIT]: true
}

/** Backend cap for `list_blocks_inner`. */
export const LIST_BLOCKS_MAX = 100

/**
 * Backend cap for `search_blocks_inner`. Although `PageRequest::new`
 * accepts up to {@link PAGINATION_MAX}, it rejects any
 * `search_blocks` limit above `MAX_SEARCH_RESULTS` (the FTS scan
 * ceiling), so the effective cap is 100.
 */
export const SEARCH_BLOCKS_MAX = 100

/**
 * Backend cap for every IPC routed through `pagination::PageRequest::new`
 * (`query_by_property`, `list_unfinished_tasks`, `list_undated_tasks`,
 * `list_tags_by_prefix`, `list_backlinks` and its grouped/unlinked
 * variants, `list_page_history`, `get_block_history`,
 * `list_page_aliases_by_prefix`, `list_property_defs`,
 * `query_by_tags`, `filtered_blocks_query`).
 *
 * NOTE: `search_blocks` is NOT in this group — it routes through
 * `PageRequest::new` (1..=200) but then the backend hard-rejects any limit
 * above `MAX_SEARCH_RESULTS` (100). Use {@link searchBlocksLimit}.
 */
export const PAGINATION_MAX = 200

/**
 * Backend cap for `list_pages_with_metadata_inner`. Like
 * {@link SEARCH_BLOCKS_MAX}, this command routes through
 * `PageRequest::new` (1..={@link PAGINATION_MAX}) but then rejects
 * anything above `MCP_PAGE_LIMIT_CAP`, so the effective cap is 100.
 *
 * `paginationLimit(200)` is inside the brand's own range yet refused by the
 * backend; use {@link LIST_PAGES_WITH_METADATA_LIMIT}.
 */
export const LIST_PAGES_WITH_METADATA_MAX = 100

/** Backend cap for `list_projected_agenda_inner`. */
export const LIST_PROJECTED_AGENDA_MAX = 500

/** Backend cap for `list_quarantined_sync_slots_inner` (a flat lookup, not paginated). */
export const LIST_QUARANTINED_SYNC_SLOTS_MAX = 100

/**
 * Build a {@link SafeLimit} from a runtime `number`, validating that
 * the value is in `[1, max]`.  Throws synchronously when out of range
 * so a bad literal fails at the call site, not at the IPC boundary
 * after a round trip.
 *
 * THROWS — use only for literal or known-valid inputs (the value is a
 * constant in the source, so a violation is a programming error that
 * SHOULD fail loudly at the call site).  For a value derived at runtime
 * (restored/persisted state, config, or a computed page size) a bad
 * value would throw a {@link RangeError} during render/effect and
 * surface as an uncaught render error — reach for {@link clampLimit}
 * instead, which degrades gracefully by clamping into range.
 */
export function safeLimit(n: number, max: number): SafeLimit {
  if (!Number.isInteger(n) || n < 1 || n > max) {
    throw new RangeError(
      `safeLimit: ${n} is outside [1, ${max}]. Pagination limits must be in this range.`,
    )
  }
  return n as SafeLimit
}

/**
 * Build a {@link SafeLimit} from a runtime `number`, clamping (never
 * throwing) into `[1, max]`.  Non-integers are floored; values below 1
 * become 1, values above `max` become `max`, and non-finite inputs
 * (`NaN`, `±Infinity`) degrade to 1.  Mirrors {@link safeLimit}'s max
 * semantics and delegates to it once the value is known-valid.
 *
 * This is the non-throwing variant for DYNAMICALLY-derived limits
 * (restored/persisted state, config, computed page sizes), where a bad
 * value should degrade gracefully rather than throw during render and
 * surface as an uncaught render error.  Use {@link safeLimit} for
 * literal/known-valid inputs.
 */
export function clampLimit(n: number, max: number = PAGINATION_MAX): SafeLimit {
  // `Math.floor(NaN)` is `NaN`, so the `|| 1` fallback also covers
  // non-finite inputs (`NaN`, `±Infinity` floor to themselves and fail
  // the `>= 1` clamp), guaranteeing a finite integer for safeLimit.
  const floored = Math.floor(n)
  const clamped = floored >= 1 ? Math.min(floored, max) : 1
  return safeLimit(clamped, max)
}

/** Shorthand for {@link safeLimit}`(n, LIST_BLOCKS_MAX)`. */
export function listBlocksLimit(n: number): SafeLimit {
  return safeLimit(n, LIST_BLOCKS_MAX)
}

/** Shorthand for {@link safeLimit}`(n, SEARCH_BLOCKS_MAX)`. */
export function searchBlocksLimit(n: number): SafeLimit {
  return safeLimit(n, SEARCH_BLOCKS_MAX)
}

/**
 * Build a {@link SafeLimit} from a runtime `number`, validating that
 * the value is in `[0, max]` — i.e. with an INCLUSIVE-zero lower bound,
 * unlike {@link safeLimit} (`[1, max]`). Throws synchronously when out
 * of range so a bad literal fails at the call site, not at the IPC
 * boundary after a round trip.
 *
 * `0` is meaningful for a few IPCs (e.g. `searchBlocksPartitioned`'s
 * `blockLimit: 0` means "link-mode: pages only, no blocks partition").
 * For limits where `0` is NOT meaningful, use {@link safeLimit}.
 */
export function safeLimitZero(n: number, max: number): SafeLimit {
  if (!Number.isInteger(n) || n < 0 || n > max) {
    throw new RangeError(
      `safeLimitZero: ${n} is outside [0, ${max}]. This limit must be in this range.`,
    )
  }
  return n as SafeLimit
}

/**
 * Shorthand for {@link safeLimitZero}`(n, SEARCH_BLOCKS_MAX)` — the
 * per-partition limit for `searchBlocksPartitioned`. Allows `0`
 * (`blockLimit: 0` = link-mode, pages only) up to the FTS scan ceiling
 * (`MAX_SEARCH_RESULTS` = 100). A literal above 100 throws at the call
 * site instead of at the IPC boundary.
 */
export function partitionedSearchLimit(n: number): SafeLimit {
  return safeLimitZero(n, SEARCH_BLOCKS_MAX)
}

/** Shorthand for {@link safeLimit}`(n, PAGINATION_MAX)`. */
export function paginationLimit(n: number): SafeLimit {
  return safeLimit(n, PAGINATION_MAX)
}

/** Shorthand for {@link safeLimit}`(n, LIST_PROJECTED_AGENDA_MAX)`. */
export function listProjectedAgendaLimit(n: number): SafeLimit {
  return safeLimit(n, LIST_PROJECTED_AGENDA_MAX)
}

/**
 * The page size the descendants tree pages with: `list_pages_with_metadata`'s
 * own cap, not the wider {@link PAGINATION_MAX} (#4805).
 */
export const LIST_PAGES_WITH_METADATA_LIMIT: SafeLimit = safeLimit(
  LIST_PAGES_WITH_METADATA_MAX,
  LIST_PAGES_WITH_METADATA_MAX,
)
