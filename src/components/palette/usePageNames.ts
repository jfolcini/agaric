/**
 * The pages a typed text names, by title or by alias, from the matcher the `[[` picker and the
 * New page dialog use. The palette's search alone loses a short title among newer lines that hold
 * the same letters, and knows no alias.
 */

import { useCallback, useEffect, useRef } from 'react'

import { type AliasRow, matchPages, type PageRow } from '@/components/block-tree/page-matcher'
import { matchesSearchFolded } from '@/lib/fold-for-search'
import { logger } from '@/lib/logger'
import { holdsWithoutMarks } from '@/lib/word-starts'
import { useSpaceStore } from '@/stores/space'

export interface PageNames {
  readonly pages: readonly PageRow[]
  readonly aliases: readonly AliasRow[]
}

export function usePageNames(): (query: string) => Promise<PageNames> {
  const spaceId = useSpaceStore((s) => s.currentSpaceId)
  // The matcher's cache: the space's titles, read once per opening, as the New page dialog does.
  const pagesListRef = useRef<PageRow[]>([])
  const generationRef = useRef(0)
  const requestSeqRef = useRef(0)
  const listed = useRef<Promise<unknown>>(Promise.resolve())
  useEffect(() => {
    pagesListRef.current = []
    listed.current = matchPages('', { pagesListRef, generationRef, requestSeqRef }).catch(
      (err: unknown) => {
        logger.warn('CommandPalette', 'listing the pages failed', undefined, err)
      },
    )
  }, [spaceId])

  return useCallback(async (query: string): Promise<PageNames> => {
    try {
      await listed.current
      const { rows, aliasRows } = await matchPages(query, {
        pagesListRef,
        generationRef,
        requestSeqRef,
      })
      // A short text also matches letters far apart in a title; a match in a block is better.
      const named = rows.filter((page) => matchesSearchFolded(page.title, query))
      // Only the pages the matcher misses, or a common word would have all of a big space ranked.
      const bare = pagesListRef.current.filter(
        ({ title }) => !matchesSearchFolded(title, query) && holdsWithoutMarks(title, query),
      )
      return { pages: [...named, ...bare], aliases: aliasRows }
    } catch (err) {
      logger.warn('CommandPalette', 'matching page names failed', undefined, err)
      return { pages: [], aliases: [] }
    }
  }, [])
}
