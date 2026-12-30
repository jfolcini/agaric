/**
 * PageBrowserCreateRow — `Create page "query"`, offered above the Pages
 * results while the search text names no page. It opens the New page
 * dialog pre-filled, where the similar-name check runs over the whole space;
 * this row only sees the loaded rows and the alias the view resolved.
 */

import { useQuery } from '@tanstack/react-query'
import { CalendarDays, Plus } from 'lucide-react'
import type React from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { unwrap } from '@/lib/app-error'
import { type BlockRow, commands } from '@/lib/bindings'
import { displayPageTitle, isDateFormattedPage } from '@/lib/date-utils'
import { logger } from '@/lib/logger'
import { openNewPageDialog } from '@/lib/overlay-events'
import { queryClient } from '@/lib/query-client'
import { requireActiveScope } from '@/lib/space-scope'

interface PageBrowserCreateRowProps {
  /** `newPageName`: nothing is offered without one. */
  name: string | null
  /** `useTypedDayPage`: offered to open, since its name is taken. */
  dayPage: Pick<BlockRow, 'id' | 'content'> | null
  onOpen: (pageId: string, title: string) => void
}

/** The page of the journal day `query` is, which the list leaves out. */
export function useTypedDayPage(query: string, spaceId: string | null): BlockRow | null {
  const day = query.trim()
  const { data } = useQuery(
    {
      queryKey: ['typedDayPage', spaceId, day],
      enabled: spaceId !== null && isDateFormattedPage(day),
      staleTime: 0,
      retry: false,
      queryFn: async () => {
        try {
          return unwrap(await commands.getJournalPageByDate(day, requireActiveScope(spaceId ?? '')))
        } catch (err) {
          logger.warn('PageBrowser', 'looking up the typed day failed', { spaceId }, err)
          throw err
        }
      },
    },
    queryClient,
  )
  return data ?? null
}

/** The name a page can be created with from the search text, or null when it names a page. */
export function newPageName(
  query: string,
  pages: readonly Pick<BlockRow, 'content'>[],
  /** The page whose alias is exactly the query, if any (`usePageBrowserFilters`). */
  aliasMatchId: string | null,
): string | null {
  const name = query.trim()
  if (name === '' || aliasMatchId != null) return null
  const lowerName = name.toLowerCase()
  return pages.some((page) => (page.content ?? '').toLowerCase() === lowerName) ? null : name
}

export function PageBrowserCreateRow({
  name,
  dayPage,
  onOpen,
}: PageBrowserCreateRowProps): React.ReactElement | null {
  const { t } = useTranslation()
  if (name === null) return null
  if (dayPage !== null) {
    const day = dayPage.content ?? name
    return (
      <Button
        variant="outline"
        className="w-full justify-start"
        data-testid="page-browser-open-day-row"
        onClick={() => onOpen(dayPage.id, day)}
      >
        <CalendarDays />
        <span className="truncate">
          {t('pageBrowser.openPageNamed', { name: displayPageTitle(day) })}
        </span>
      </Button>
    )
  }
  return (
    <Button
      variant="outline"
      className="w-full justify-start"
      data-testid="page-browser-create-row"
      onClick={() => openNewPageDialog(name)}
    >
      <Plus />
      <span className="truncate">{t('pageBrowser.createPageNamed', { name })}</span>
    </Button>
  )
}
