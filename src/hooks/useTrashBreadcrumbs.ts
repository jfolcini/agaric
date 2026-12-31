/**
 * useTrashBreadcrumbs — original-location breadcrumb resolution for
 * TrashView rows.
 *
 * Resolves every distinct `page_id` (the owning page of a trashed block)
 * to a ResolvedBlock (or `null` when that page was itself purged) and
 * exposes a `getPageLabel` helper that returns the user-visible
 * breadcrumb string: the page's title, marked when the page is in the Trash
 * too. Resolving `page_id` rather than `parent_id` means a
 * deeply-nested trashed block reports the page it lived in, not its
 * immediate parent block. Extracted from TrashView.tsx.
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { unwrap } from '@/lib/app-error'
import type { BlockRow, ResolvedBlock } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { displayPageTitle } from '@/lib/date-utils'
import { logger } from '@/lib/logger'
import { requireActiveScope } from '@/lib/space-scope'
import { useSpaceStore } from '@/stores/space'

export function useTrashBreadcrumbs(blocks: BlockRow[]): {
  /** The row's "from" line, null when it has none, undefined while its page's name is being read. */
  getPageLabel: (block: BlockRow) => string | null | undefined
  /** The title of the page a restored block is back on, or null when unknown. */
  getPageTitle: (block: BlockRow) => string | null
} {
  const currentSpaceId = useSpaceStore((s) => s.currentSpaceId)
  const { t } = useTranslation()
  const [pageMap, setPageMap] = useState<Map<string, ResolvedBlock | null>>(new Map())
  const [failed, setFailed] = useState(false)

  const pageIds = useMemo(() => {
    const ids = new Set<string>()
    for (const block of blocks) {
      if (block.page_id) ids.add(block.page_id)
    }
    return Array.from(ids)
  }, [blocks])

  useEffect(() => {
    if (pageIds.length === 0 || currentSpaceId == null) return
    let cancelled = false
    commands
      .batchResolve(pageIds, requireActiveScope(currentSpaceId))
      .then(unwrap)
      .then((resolved) => {
        if (cancelled) return
        const map = new Map<string, ResolvedBlock | null>()
        for (const r of resolved) {
          map.set(r.id, r)
        }
        // Mark missing IDs as null (the owning page was deleted and purged).
        for (const id of pageIds) {
          if (!map.has(id)) map.set(id, null)
        }
        setPageMap(map)
        setFailed(false)
      })
      .catch((err) => {
        if (!cancelled) setFailed(true)
        logger.warn('TrashView', 'breadcrumb resolution failed', undefined, err)
      })
    return () => {
      cancelled = true
    }
  }, [pageIds, currentSpaceId])

  const getPageLabel = useCallback(
    (block: BlockRow): string | null | undefined => {
      // A page is its own owning page: it was deleted from nowhere.
      if (!block.page_id || block.page_id === block.id) return null
      const resolved = pageMap.get(block.page_id)
      if (resolved === undefined) return failed ? null : undefined
      // A page in the Trash too still has its title; only a purged one is unnamed.
      if (resolved === null || (resolved.deleted && resolved.title === null)) {
        return t('trash.deletedPage')
      }
      const title = displayPageTitle(resolved.title ?? t('common.untitled'))
      return resolved.deleted ? t('trash.deletedPageNamed', { page: title }) : title
    },
    [pageMap, failed, t],
  )
  const getPageTitle = useCallback(
    (block: BlockRow): string | null => {
      if (block.page_id === null || block.page_id === block.id) return null
      return pageMap.get(block.page_id)?.title ?? null
    },
    [pageMap],
  )
  return { getPageLabel, getPageTitle }
}
