/**
 * SourcePageFilterForm — the `source-page` category of Add filter: *is* or
 * *is not*, then one of the pages the loaded references come from, picked from
 * a searchable list (most references first).
 */

import type React from 'react'
import { useImperativeHandle, useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { FilterFormHandle } from '@/components/backlink-filter/categories/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { MenuPopoverContent } from '@/components/ui/menu-popover-content'
import { menuRowVariants } from '@/components/ui/menu-row'
import { Popover, PopoverTrigger } from '@/components/ui/popover'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { matchesSearchFolded } from '@/lib/fold-for-search'
import { cn } from '@/lib/utils'

export interface SourcePageOption {
  pageId: string
  pageTitle: string | null
  blockCount: number
}

export interface SourcePageFilterFormProps {
  /** The pages the loaded references come from. */
  sourcePages: SourcePageOption[]
  ref?: React.Ref<FilterFormHandle>
}

export function SourcePageFilterForm({
  sourcePages,
  ref,
}: SourcePageFilterFormProps): React.ReactElement {
  const { t } = useTranslation()
  const [exclude, setExclude] = useState(false)
  const [pageId, setPageId] = useState('')
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')

  useImperativeHandle(
    ref,
    () => ({ getState: () => ({ sourcePageId: pageId, sourcePageExclude: exclude }) }),
    [pageId, exclude],
  )

  const untitled = t('block.untitled')
  const titleOf = (page: SourcePageOption): string => page.pageTitle ?? untitled

  const sorted = sourcePages.toSorted((a, b) => b.blockCount - a.blockCount)
  // Unicode-aware fold.
  const filteredPages = search.trim()
    ? sorted.filter((p) => matchesSearchFolded(titleOf(p), search))
    : sorted

  const picked = sourcePages.find((p) => p.pageId === pageId)

  return (
    <>
      <Select value={exclude ? 'is-not' : 'is'} onValueChange={(v) => setExclude(v === 'is-not')}>
        <SelectTrigger size="sm" aria-label={t('backlink.comparisonOpLabel')}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="is">{t('backlink.sourcePageIs')}</SelectItem>
          <SelectItem value="is-not">{t('backlink.sourcePageIsNot')}</SelectItem>
        </SelectContent>
      </Select>
      <Popover open={open} onOpenChange={setOpen} sheetTitle={t('sourceFilter.filterLabel')}>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="sm" data-testid="source-page-picker">
            {picked ? titleOf(picked) : t('backlink.selectSourcePage')}
          </Button>
        </PopoverTrigger>
        <MenuPopoverContent
          className="p-3"
          align="start"
          aria-label={t('sourceFilter.filterLabel')}
        >
          <div className="space-y-2">
            <Input
              placeholder={t('sourceFilter.searchPlaceholder')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-8 text-sm"
              aria-label={t('sourceFilter.searchLabel')}
            />
            <ScrollArea className="max-h-48">
              <div className="space-y-0.5">
                {filteredPages.map((page) => (
                  <button
                    key={page.pageId}
                    type="button"
                    className={cn('source-page-filter-item', menuRowVariants())}
                    onClick={() => {
                      setPageId(page.pageId)
                      setOpen(false)
                    }}
                  >
                    <span className="flex-1 truncate">{titleOf(page)}</span>
                    <span className="text-muted-foreground">({page.blockCount})</span>
                  </button>
                ))}
                {filteredPages.length === 0 && (
                  <div className="px-2 py-1 text-xs text-muted-foreground">
                    {t('sourceFilter.noPagesFound')}
                  </div>
                )}
              </div>
            </ScrollArea>
          </div>
        </MenuPopoverContent>
      </Popover>
    </>
  )
}
