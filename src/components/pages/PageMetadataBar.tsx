/**
 * PageMetadataBar — the muted line at the very bottom of the page editor.
 *
 * Displays word count, block count, and created date (extracted from the
 * page block's ULID).
 */

import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { getAppLocaleTag } from '@/lib/date-locale'
import { ulidToDate } from '@/lib/format'
import type { FlatBlock } from '@/lib/tree-utils'

/** Count total words across all blocks by splitting content on whitespace. */
export function countWords(blocks: FlatBlock[]): number {
  let total = 0
  for (const block of blocks) {
    const content = block.content
    if (!content) continue
    const trimmed = content.trim()
    if (trimmed.length === 0) continue
    total += trimmed.split(/\s+/).length
  }
  return total
}

export interface PageMetadataBarProps {
  blocks: FlatBlock[]
  pageId: string
}

export function PageMetadataBar({ blocks, pageId }: PageMetadataBarProps) {
  const { t } = useTranslation()

  const wordCount = useMemo(() => countWords(blocks), [blocks])
  const blockCount = blocks.length

  // #4555 — `getAppLocaleTag()` (`i18n.language`) instead of an implicit
  // `undefined`/OS-locale guess, so this can never disagree with the UI
  // catalog it renders next to. Read outside the memo and listed as a dep
  // so a future `changeLanguage()` re-formats this (this component already
  // re-renders on language change via `useTranslation()` above).
  const appLocale = getAppLocaleTag()
  const createdDate = useMemo(() => {
    const date = ulidToDate(pageId)
    if (!date) return null
    return date.toLocaleDateString(appLocale, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    })
  }, [pageId, appLocale])

  return (
    <p className="page-metadata-bar text-xs text-muted-foreground" data-testid="metadata-content">
      {t('metadata.wordCount', { count: wordCount })}
      {' · '}
      {t('metadata.blockCount', { count: blockCount })}
      {createdDate && (
        <>
          {' · '}
          {t('metadata.created', { date: createdDate })}
        </>
      )}
    </p>
  )
}
