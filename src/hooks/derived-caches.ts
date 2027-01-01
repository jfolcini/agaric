/**
 * The one reset for every cache derived from block data, for a write that
 * reached the backend without going through a page store: a sync or MCP write
 * (`reloadChangedPageStores`), an import (`useImportRunner`), an undo or redo
 * (`refreshAfterUndoRedo`), a rebuild of the caches themselves
 * (`useReconciliationReport`). No event names what such a write touched, so all
 * of them are dropped; a cache added later goes here, and every caller gets it.
 * The change feed's event for local commits names its domains, and drops only
 * their caches (`invalidateDomains`).
 *
 * Not here: the page stores and the resolve store, which each caller reloads
 * for the pages it can name (a tree reads its rows' properties again on each
 * load of its store), and the space list, which only a peer changes.
 */

import { readAgain } from '@/hooks/useInvalidateOnCounter'
import { recordAttachmentInvalidation } from '@/lib/attachment-invalidation'
import type { ChangeDomain } from '@/lib/bindings'
import { recordBlockPropertyChange } from '@/lib/block-property-events'
import { invalidateCalendarPageDates } from '@/lib/calendar-page-dates-cache'
import { recordGraphStructureChange } from '@/lib/graph-structure-events'
import { invalidateNameCaches } from '@/lib/name-change-bus'
import { invalidatePropertyCaches } from '@/lib/property-caches'
import { queryClient } from '@/lib/query-client'

// Defined here, not in their components: those are UI this module must not load.
export const PAGE_BROWSER_QUERY_ROOT = 'pageBrowserData'
export const TRASH_QUERY_ROOT = 'trash'
export const TRASH_COUNT_QUERY_ROOT = 'trashCount'
export const BLOCK_REF_PEEK_QUERY_ROOT = 'blockRefPeek'
export const SUGGESTED_PROPERTIES_QUERY_ROOT = 'suggestedProperties'
export const TAG_FIELDS_QUERY_ROOT = 'tagProperties'
export const PAGE_HISTORY_QUERY_ROOT = 'pageHistory'
export const BLOCK_HISTORY_QUERY_ROOT = 'blockHistory'

/**
 * Mark the Pages list stale: after any local write (the change feed's
 * `blocks:changed`) or an out-of-band one (a synced peer or an MCP
 * agent). A mounted list refetches now, an unmounted one on its next
 * mount; TanStack refetches every loaded page in order from page 1,
 * recomputing each cursor from the fresh rows.
 */
export function invalidatePageBrowserData(): void {
  void queryClient.invalidateQueries({ queryKey: [PAGE_BROWSER_QUERY_ROOT] })
}

/** The open History list and a block's: every op is an entry, whatever its domain. */
function invalidateHistory(): void {
  readAgain([PAGE_HISTORY_QUERY_ROOT])
  readAgain([BLOCK_HISTORY_QUERY_ROOT])
}

/** The fields and defaults a tag gives, which are properties of the tag. */
function invalidateTagFields(): void {
  void queryClient.invalidateQueries({ queryKey: [TAG_FIELDS_QUERY_ROOT] })
}

function invalidateBlockQueries(): void {
  for (const root of [
    TRASH_QUERY_ROOT,
    TRASH_COUNT_QUERY_ROOT,
    BLOCK_REF_PEEK_QUERY_ROOT,
    SUGGESTED_PROPERTIES_QUERY_ROOT,
  ]) {
    void queryClient.invalidateQueries({ queryKey: [root] })
  }
}

/**
 * The caches each change domain can stale, for the change feed's
 * `blocks:changed`, which names the domains of the local commits it covers.
 * The Pages list and History are in every domain an op can carry: a row shows
 * its page's own task fields and the time of the newest op on any block of the
 * page, and History lists the ops.
 */
const DOMAIN_INVALIDATIONS: Record<ChangeDomain, ReadonlyArray<() => void>> = {
  // Links: the Graph, the references panels and query blocks. Pages: the Pages
  // list, and the journal's day-to-page map. Blocks: the Trash list and its
  // badge, the `((ref))` peek, and the keys a block's tags offer it.
  structure: [
    recordGraphStructureChange,
    invalidatePageBrowserData,
    invalidateCalendarPageDates,
    invalidateBlockQueries,
    invalidateHistory,
  ],
  // Task state and dates: the agenda, Due, Done and Unfinished panels, search;
  // and the property key and value lists, and the open page's own properties.
  properties: [
    recordBlockPropertyChange,
    invalidatePropertyCaches,
    invalidatePageBrowserData,
    invalidateTagFields,
    invalidateHistory,
  ],
  // The space's definitions, which `invalidatePropertyCaches` also drops.
  property_defs: [invalidatePropertyCaches],
  // Page and tag names: the `[[` and `#` pickers, tag views, and the bookmark
  // list (`src/lib/starred-pages.ts`); a title is also a journal date.
  names: [
    invalidateNameCaches,
    invalidatePageBrowserData,
    invalidateCalendarPageDates,
    invalidateHistory,
  ],
  // Attachment lists and badges, which re-read only on this signal.
  attachments: [recordAttachmentInvalidation, invalidatePageBrowserData, invalidateHistory],
}

const ALL_DOMAINS = Object.keys(DOMAIN_INVALIDATIONS) as ChangeDomain[]

/** Drop the caches `domains` can have staled; `null` or absent means every domain. */
export function invalidateDomains(domains?: readonly ChangeDomain[] | null): void {
  const invalidations = new Set((domains ?? ALL_DOMAINS).flatMap((d) => DOMAIN_INVALIDATIONS[d]))
  for (const invalidate of invalidations) invalidate()
}

export function invalidateDerivedCaches(): void {
  invalidateDomains(null)
}
