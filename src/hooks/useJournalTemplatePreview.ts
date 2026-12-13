import { useEffect, useState } from 'react'

import { useToday } from '@/hooks/useToday'
import type { DayEntry } from '@/lib/date-utils'
import { logger } from '@/lib/logger'
import { type JournalTemplatePreviewBlock, loadJournalTemplatePreview } from '@/lib/template-utils'

export interface JournalTemplatePreviewState {
  /** Whether the space has a journal template; `undefined` while it loads. */
  hasTemplate: boolean | undefined
  /** What the daily view shows in place of `dailyEntry`'s page: today's template while today has none. */
  dailyPreview: JournalTemplatePreviewBlock[] | null
  /** The daily view waits on the template before it can say what today shows. */
  dailyPending: boolean
}

/**
 * Today's journal template preview in `spaceId` ({@link loadJournalTemplatePreview}).
 * With a template, today is not created on arrival: the daily view shows the
 * template instead and creates the day once the user starts writing in it, so
 * a day nobody wrote in never becomes a page. A failed load counts as no
 * template, so the journal falls back to creating the day on arrival.
 */
export function useJournalTemplatePreview(
  spaceId: string | null,
  dailyEntry: DayEntry | null,
): JournalTemplatePreviewState {
  const todayStr = useToday()
  const key = `${spaceId ?? ''}|${todayStr}`
  const [result, setResult] = useState<{
    key: string
    preview: JournalTemplatePreviewBlock[] | null
  } | null>(null)
  // Only the daily view reads it.
  const daily = dailyEntry != null
  const loaded = result?.key === key
  useEffect(() => {
    if (!daily || loaded) return
    let cancelled = false
    const load =
      spaceId == null ? Promise.resolve(null) : loadJournalTemplatePreview(spaceId, todayStr)
    load
      .then((preview) => {
        if (!cancelled) setResult({ key, preview })
      })
      .catch((err: unknown) => {
        logger.warn('useJournalTemplatePreview', 'journal template load failed', { spaceId }, err)
        if (!cancelled) setResult({ key, preview: null })
      })
    return () => {
      cancelled = true
    }
  }, [daily, loaded, key, spaceId, todayStr])

  const preview = result?.key === key ? result.preview : undefined
  const blankToday = dailyEntry?.dateStr === todayStr && dailyEntry.pageId == null
  return {
    hasTemplate: preview === undefined ? undefined : preview != null,
    dailyPreview: blankToday ? (preview ?? null) : null,
    dailyPending: blankToday && preview === undefined,
  }
}
