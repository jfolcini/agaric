/**
 * Shared palette value types. Extracted from CommandPalette.tsx.
 */

import type { SearchBlockRow } from '@/lib/bindings'

/**
 * Merged palette group: a page header + ≤ N block hits + a surplus
 * Count. Migrated verbatim so the visual contract stays
 * stable across the rewrite.
 */
export interface PaletteGroup {
  pageId: string
  pageTitle: string
  /** True when the page itself (`block_type = 'page'`) matched. */
  hasPageNameMatch: boolean
  /** The page's other name that holds the text, if one does. */
  alias?: string
  /** Block hits already capped to `MAX_MATCHES_PER_GROUP`. */
  matches: SearchBlockRow[]
  /** Number of matches dropped by the per-group cap. */
  surplus: number
  /** Blended FTS+fuzzy score used for the ordering by band. */
  score: number
}
