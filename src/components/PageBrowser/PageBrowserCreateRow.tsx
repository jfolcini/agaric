/**
 * PageBrowserCreateRow — `Create page "query"`, offered beside the Pages
 * results while the search text names no page. It opens the New page
 * dialog pre-filled, where the similar-name check runs over the whole space;
 * this row only sees the loaded rows and the alias the view resolved.
 */

import { Plus } from 'lucide-react'
import type React from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import type { BlockRow } from '@/lib/bindings'
import { openNewPageDialog } from '@/lib/overlay-events'

interface PageBrowserCreateRowProps {
  /** `newPageName`: nothing is offered without one. */
  name: string | null
  /** The other of the row's two places has it. */
  hidden: boolean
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
  hidden,
}: PageBrowserCreateRowProps): React.ReactElement | null {
  const { t } = useTranslation()
  if (name === null || hidden) return null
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
