/**
 * ResultCountSummary — "N matches in M pages" header above the first
 * Search-result group, or "First N matches" while there are more to load.
 *
 * Empty result counts render nothing — the SearchPanel surfaces
 * its empty state elsewhere when `searched && !loading &&
 * results.length === 0`. Matches and pages are two independent quantities,
 * so each gets its own `_one` / `_other` key and the page phrase is
 * interpolated into the match phrase.
 */

import type React from 'react'
import { useTranslation } from 'react-i18next'

export interface ResultCountSummaryProps {
  /** Total matching blocks across all groups. */
  matchCount: number
  /** Total distinct pages containing at least one match: none when only tags match. */
  pageCount: number
  /** More matches are there to load, so neither number is the whole. */
  hasMore: boolean
}

export function ResultCountSummary({
  matchCount,
  pageCount,
  hasMore,
}: ResultCountSummaryProps): React.ReactElement | null {
  const { t } = useTranslation()
  if (matchCount === 0) return null

  let text: string
  if (hasMore) text = t('search.firstMatches', { count: matchCount })
  else if (pageCount > 0) {
    text = t('search.matchCount', {
      count: matchCount,
      pages: t('search.pageCount', { count: pageCount }),
    })
  } else if (matchCount === 1) text = t('search.matchCountInGroupSingular')
  else text = t('search.matchCountInGroupPlural', { count: matchCount })

  return (
    <div
      data-testid="search-result-count-summary"
      className="text-xs text-muted-foreground px-3 py-1"
    >
      {text}
    </div>
  )
}
