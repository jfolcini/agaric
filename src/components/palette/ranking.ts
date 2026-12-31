/**
 * Palette result ranking — merge the two FTS partitions into capped,
 * band-ordered palette groups. Extracted from CommandPalette.tsx;
 * migrated verbatim so the visual contract stays
 * stable across the rewrite. Re-exported from CommandPalette.tsx for
 * the existing test import path.
 */

import type { AliasRow } from '@/components/block-tree/page-matcher'
import { MAX_MATCHES_PER_GROUP, MAX_PAGE_GROUPS } from '@/components/palette/constants'
import type { PaletteGroup } from '@/components/palette/types'
import type { SearchBlockRow } from '@/lib/bindings'
import { untitledOr } from '@/lib/block-title'
import { t } from '@/lib/i18n'
import { jaroWinkler } from '@/lib/jaro-winkler'
import { holdsWithoutMarks, withoutMarks } from '@/lib/word-starts'

/**
 * Merge the two FTS partitions into capped palette groups.
 *
 * - Each `pages` row seeds a group (page-name match band).
 * - Each `blocks` row appends to the existing group keyed by `page_id`,
 *   or seeds a content-only group when no page row exists for it, titled from
 *   `pageTitles` (a block row carries only its page's id).
 * - Each `aliases` row names its page's group, and seeds one when nothing else did; a page is
 *   ranked by the better of its title, its title without the folders, and its alias.
 * Groups are ordered by band:
 *   exact name → exact name in a folder → prefix → contains → content-only,
 *   within a band the pages in `recentIds` first, then by the fuzzy score.
 * - Group count capped at `MAX_PAGE_GROUPS` (8).
 * - Matches per group capped at `MAX_MATCHES_PER_GROUP` (2); surplus
 *   surfaces as a "+N more" pill row.
 *
 * Migrated verbatim `mergeAndRankGroups` — same input
 * shape, same output shape, same scoring. Tests carry over unchanged.
 */
export function mergeAndRankGroups(
  pages: ReadonlyArray<Pick<SearchBlockRow, 'id' | 'content'>>,
  blocks: ReadonlyArray<SearchBlockRow>,
  query: string,
  pageTitles: Readonly<Record<string, string>>,
  aliases: readonly AliasRow[] = [],
  recentIds: ReadonlySet<string> = new Set(),
): PaletteGroup[] {
  const groups = new Map<string, PaletteGroup>()
  const order: string[] = []
  const lower = query.toLowerCase()

  function ensureGroup(pageId: string, title: string, fromPageRow: boolean): PaletteGroup {
    let group = groups.get(pageId)
    if (group == null) {
      group = {
        pageId,
        pageTitle: title,
        hasPageNameMatch: fromPageRow,
        matches: [],
        surplus: 0,
        score: 0,
      }
      groups.set(pageId, group)
      order.push(pageId)
    } else if (fromPageRow) {
      group.hasPageNameMatch = true
      group.pageTitle = title
    }
    return group
  }

  for (const row of pages) {
    const title = row.content ?? t('common.untitled')
    ensureGroup(row.id, title, true)
  }
  for (const row of blocks) {
    if (row.block_type === 'page') {
      const title = row.content ?? t('common.untitled')
      ensureGroup(row.id, title, true)
      continue
    }
    const pageId = row.page_id
    if (pageId == null) continue
    const group = ensureGroup(pageId, pageTitles[pageId] ?? t('common.untitled'), false)
    if (group.matches.length < MAX_MATCHES_PER_GROUP) {
      group.matches.push(row)
    } else {
      group.surplus += 1
    }
  }

  for (const { id, alias, title } of aliases) {
    // The shortest alias comes first, so it is the closest to the text.
    ensureGroup(id, untitledOr(title), false).alias ??= alias
  }

  for (const id of order) {
    const g = groups.get(id)
    if (g == null) continue
    // Less than a band is worth, more than the letters within one.
    g.score = scoreGroup(g, lower) + (recentIds.has(id) ? 0.35 : 0)
  }

  const orderedIds = [...order].toSorted((a, b) => {
    const ga = groups.get(a)
    const gb = groups.get(b)
    if (ga == null || gb == null) return 0
    if (ga.score !== gb.score) return gb.score - ga.score
    return order.indexOf(a) - order.indexOf(b)
  })

  const out: PaletteGroup[] = []
  for (let i = 0; i < orderedIds.length && i < MAX_PAGE_GROUPS; i++) {
    const id = orderedIds[i]
    if (id == null) continue
    const g = groups.get(id)
    if (g != null) out.push(g)
  }
  return out
}

/** A page's own name, without the folders it is in. */
function lastPart(title: string): string {
  return title.slice(title.lastIndexOf('/') + 1)
}

function scoreGroup(group: PaletteGroup, lowerQuery: string): number {
  if (lowerQuery.length === 0) return 0
  const byTitle = Math.max(
    scoreName(group.pageTitle, lowerQuery),
    scoreName(lastPart(group.pageTitle), lowerQuery, 4),
  )
  return group.alias === undefined ? byTitle : Math.max(byTitle, scoreName(group.alias, lowerQuery))
}

function bandOf(name: string, query: string, exact: number): number {
  if (name === query) return exact
  if (name.startsWith(query)) return 3
  return name.includes(query) ? 2 : 1
}

function scoreName(name: string, lowerQuery: string, exact = 5): number {
  const band = holdsWithoutMarks(name, lowerQuery)
    ? bandOf(withoutMarks(name), withoutMarks(lowerQuery), exact)
    : bandOf(name.toLowerCase(), lowerQuery, exact)
  return 0.7 * band + 0.3 * jaroWinkler(name, lowerQuery)
}
