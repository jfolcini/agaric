/**
 * usePageBlockTags — the tags attached to each block of the page whose store is
 * in context, one `list_block_tags_in_page` read per page, whatever its size.
 * Only the blocks with a tag are in the map.
 *
 * The graph-structure counter in the key moves with every tag added, removed,
 * undone or deleted, here, over MCP or by a sync; `placeholderData` keeps the
 * old chips on screen while the next read runs. Both as in `useBlockRefCounts`.
 *
 * Block mode and an embed read it through {@link BlockTagsContext}; page mode
 * hands it to its node views (`PageModeEditor`).
 */

import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { createContext, useContext, useMemo } from 'react'

import { useGraphStructureEvents } from '@/hooks/useGraphStructureEvents'
import { unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { queryClient } from '@/lib/query-client'
import { usePageBlockStore } from '@/stores/page-blocks'

export type BlockTags = Readonly<Record<string, readonly string[]>>

const NONE: BlockTags = {}

export function usePageBlockTags(): BlockTags {
  const pageId = usePageBlockStore((s) => s.rootParentId)
  const { structureKey } = useGraphStructureEvents()
  const { data } = useQuery(
    {
      queryKey: ['pageBlockTags', pageId, structureKey],
      queryFn: async () => {
        try {
          const rows = unwrap(await commands.listBlockTagsInPage(pageId as string))
          const tags: Record<string, string[]> = {}
          for (const { block_id, tag_id } of rows) (tags[block_id] ??= []).push(tag_id)
          return tags
        } catch (err) {
          logger.warn('usePageBlockTags', 'reading the page’s tags failed', { pageId }, err)
          return NONE
        }
      },
      enabled: Boolean(pageId),
      placeholderData: keepPreviousData,
    },
    queryClient,
  )
  return data ?? NONE
}

export const BlockTagsContext = createContext<BlockTags>(NONE)

/** Those of `tagIds` that `content` does not show as a chip of its own. */
export function tagsBesideText(
  tagIds: readonly string[] | undefined,
  content: string,
): readonly string[] {
  return (tagIds ?? []).filter((id) => !content.includes(`#[${id}]`))
}

/** The tags `blockId`'s row shows as chips under its text. */
export function useBlockTagChips(blockId: string, content: string): readonly string[] {
  const tagIds = useContext(BlockTagsContext)[blockId]
  return useMemo(() => tagsBesideText(tagIds, content), [tagIds, content])
}
