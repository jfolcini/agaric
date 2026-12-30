/**
 * PageFilters — where the Pages filters are: a row of their own under the
 * header, or on a touch phone a `FiltersSheet` in the header's row and the
 * added filters on one line under it. The journal filter, on from the start, is
 * a switch in the sheet, so the phone's chips, and the number on its button, are
 * the filters the user added.
 */

import type React from 'react'
import { useTranslation } from 'react-i18next'

import { FiltersSheet } from '@/components/filters/FiltersSheet'
import {
  PageBrowserFilterRow,
  type PageBrowserFilterRowProps,
} from '@/components/PageBrowser/PageBrowserFilterRow'
import { ToggleRow } from '@/components/ui/toggle-row'
import { useIsTouch } from '@/hooks/useIsTouch'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import {
  EXCLUDE_JOURNAL_PAGES_FILTER,
  isExcludeJournalPagesFilter,
} from '@/stores/pageBrowserFilters'

export interface PageFiltersProps extends PageBrowserFilterRowProps {
  /** In the header's row of controls, or under the header. */
  place: 'header' | 'body'
  hasPages: boolean
  loading: boolean
}

export function PageFilters({
  place,
  hasPages,
  loading,
  ...props
}: PageFiltersProps): React.ReactElement | null {
  const { t } = useTranslation()
  const isTouch = useIsTouch()
  const phoneLayout = usePhoneLayout()
  if (!(isTouch && phoneLayout)) {
    // With no pages there is nothing to filter, unless a filter is what emptied the list.
    // While the list reloads too: the row would leave with the button that was pressed in it.
    const shown = hasPages || loading || props.filters.length > 0
    return place === 'body' && shown ? <PageBrowserFilterRow {...props} /> : null
  }

  const { filters, onAddFilter, onRemoveFilter } = props
  const journalIndex = filters.findIndex(isExcludeJournalPagesFilter)
  const added = filters.filter((filter) => !isExcludeJournalPagesFilter(filter))
  const row = (
    <PageBrowserFilterRow
      {...props}
      filters={added}
      onRemoveFilter={(index) => onRemoveFilter(filters.findIndex((f) => f === added[index]))}
      line={place === 'body'}
    />
  )
  if (place === 'body') return row
  // Here without pages too: the list is empty while it reloads, under the open sheet.
  return (
    <FiltersSheet count={added.length}>
      <ToggleRow
        id="pages-exclude-journal"
        label={t('pageBrowser.filter.facetExcludeJournalPages')}
        checked={journalIndex !== -1}
        onCheckedChange={(on) =>
          on ? onAddFilter(EXCLUDE_JOURNAL_PAGES_FILTER) : onRemoveFilter(journalIndex)
        }
      />
      {row}
    </FiltersSheet>
  )
}
