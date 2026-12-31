/**
 * PageBrowserHeader — header for `PageBrowser`.
 *
 * Search first: under the title, the first row is the search input,
 * the count, the sort dropdown, saved views and the New page button that
 * opens the New page dialog; below it, the named buttons that open Templates and Advanced query.
 * Tags, Graph and Trash are in the app sidebar.
 * A phone gets one row: search, Filters, sort as an icon, a ⋮ menu holding
 * saved views and the view buttons, and New page as an outlined icon. So does a
 * narrow pane beside the sidebar, where the full row would wrap; its filters
 * keep their row, its count is beside the title and its New page is filled.
 * The search input is the view's primary focus only with a fine pointer, so
 * entering the view on a phone does not raise the keyboard over the list.
 * The list state lives in the orchestrator (`PageBrowser`) and is passed in
 * as props; the view buttons read the navigation store themselves.
 */

import { ArrowUpDown, MoreVertical, Plus } from 'lucide-react'
import type React from 'react'
import { useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { SavedViewsDropdown } from '@/components/PageBrowser/SavedViewsDropdown'
import { Button } from '@/components/ui/button'
import { FeaturePageHeader } from '@/components/ui/feature-page-header'
import { IconButton } from '@/components/ui/icon-button'
import { PopoverMenuItem } from '@/components/ui/popover-menu-item'
import { SearchInput } from '@/components/ui/search-input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useIsTouch } from '@/hooks/useIsTouch'
import type { SortOption } from '@/hooks/usePageBrowserSort'
import { usePaneAtLeast } from '@/hooks/usePaneAtLeast'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { useRegisterSearchFocus } from '@/hooks/usePrimaryFocus'
import { NAV_ITEMS } from '@/lib/nav-items'
import { openNewPageDialog } from '@/lib/overlay-events'
import type { SavedPagesView } from '@/lib/saved-pages-views'
import { cn } from '@/lib/utils'
import { useNavigationStore } from '@/stores/navigation'

/** The pane, in px, whose full row fits; German and French need a little more. */
const FULL_ROW_MIN_PANE_WIDTH = 800

const VIEW_BUTTONS = (['templates', 'query'] as const).flatMap((view) =>
  NAV_ITEMS.filter((item) => item.id === view),
)

export interface PageBrowserHeaderProps {
  /**
   * When true, renders the count, sort and saved views. Search and New page
   * always render: search is the view's primary focus, taken before the
   * first page load lands.
   */
  showSortAndViews: boolean
  filterText: string
  onFilterTextChange: (value: string) => void
  onSearchKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void
  /** The list the search box's arrows move in, and the row its Enter opens. */
  searchListId?: string
  activeRowId?: string | undefined
  /** A touch phone's Filters button; elsewhere the filters have a row of their own. */
  filters?: React.ReactNode
  sortOption: SortOption
  onSortChange: (value: SortOption) => void
  /**
   * Total number of pages available (from the backend `total_count`).
   * When omitted, the count chip is not rendered.
   */
  totalCount?: number | undefined
  /**
   * Number of pages matching the current filter (post-filter).
   * Drives the "X of Y matching" form when a filter is active.
   */
  filteredCount?: number | undefined
  /**
   * True when the free-text search box is non-empty. The
   * text box narrows the loaded set client-side, so its count chip is
   * "X of Y matching" (loaded-narrowed numerator over the filtered
   * total). Distinct from `hasChipFilters` so the count chip can pick a
   * numerator/denominator that share a basis.
   */
  hasTextQuery?: boolean
  /**
   * True when a compound-filter chip beside the default journal chip is
   * active. Chips narrow server-side, so their count chip is "{{count}}
   * matching pages" using the filtered total (`totalCount`), avoiding the
   * skew of pairing a loaded numerator with a filtered-total denominator.
   */
  hasChipFilters?: boolean
  /** Saved Pages views (#2003 piece 1) — sort/filters snapshots. */
  savedViews: SavedPagesView[]
  /** The saved view matching the current tuple, or `null` if none matches. */
  activeSavedView: SavedPagesView | null
  /** The saved view the list comes from and no longer matches. */
  changedSavedView: SavedPagesView | null
  onSaveViewChanges: (view: SavedPagesView) => void
  onApplySavedView: (view: SavedPagesView) => void
  onDeleteSavedView: (view: SavedPagesView) => void
  onSaveCurrentView: (name: string) => Promise<string | null>
}

export function PageBrowserHeader({
  showSortAndViews,
  filterText,
  onFilterTextChange,
  onSearchKeyDown,
  searchListId,
  activeRowId,
  filters,
  sortOption,
  onSortChange,
  totalCount,
  filteredCount,
  hasTextQuery,
  hasChipFilters,
  savedViews,
  activeSavedView,
  changedSavedView,
  onSaveViewChanges,
  onApplySavedView,
  onDeleteSavedView,
  onSaveCurrentView,
}: PageBrowserHeaderProps): React.ReactElement {
  const { t } = useTranslation()
  const setView = useNavigationStore((s) => s.setView)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const isTouch = useIsTouch()
  const phoneLayout = usePhoneLayout()
  const shortRow = !usePaneAtLeast(FULL_ROW_MIN_PANE_WIDTH, true) || phoneLayout
  // Where the bottom bar's filled capture button shows, it is the one filled create.
  const captureButtonShown = isTouch && phoneLayout
  useRegisterSearchFocus(searchInputRef)
  // PageBrowser pagination UX + small muted text near
  // the search input so users always know roughly how many pages
  // they're looking at. Three forms, each with a basis-consistent
  // numerator/denominator:
  //  (a) no chips, no text → "312 pages"            (countAll, the total)
  //  (b) free-text query   → "23 of 312 matching"   (countFiltered: the
  //      loaded set narrowed by the text box over the filtered total)
  //  (c) chips, no text    → "312 matching pages"    (countMatching: the
  //      server-side filtered total — chips narrow server-side, so
  //      pairing a loaded numerator with a filtered-total denominator
  //      would skew; show just the total instead)
  // Hidden when `totalCount` is `undefined` (backend didn't report).
  const countLabel: string | null = (() => {
    if (typeof totalCount !== 'number') return null
    // (b) The free-text box narrows the loaded set client-side, so its
    // numerator is the loaded-narrowed count over the filtered total.
    // Takes precedence over chips because the text box always re-narrows
    // whatever the chips already filtered.
    if (hasTextQuery && typeof filteredCount === 'number') {
      return t('pageBrowser.countFiltered', {
        loaded: filteredCount,
        total: totalCount,
      })
    }
    // (c) Chips active but the text box is empty → the filtered total IS
    // the result count, so a single-number "matching pages" form keeps
    // the basis consistent.
    if (hasChipFilters) {
      return t('pageBrowser.countMatching', { count: totalCount })
    }
    // (a) Unfiltered → the grand total.
    return t('pageBrowser.countAll', { count: totalCount })
  })()
  const count =
    showSortAndViews && countLabel !== null ? (
      <span
        className="text-xs text-muted-foreground whitespace-nowrap"
        data-testid="page-browser-count"
      >
        {countLabel}
      </span>
    ) : null
  const moreTrigger = (
    <IconButton
      variant="ghost"
      className="coarse:size-(--touch-target)"
      tooltip={t('pageBrowser.moreMenu')}
      ariaLabel={t('pageBrowser.moreMenu')}
      data-testid="page-browser-more"
    >
      <MoreVertical />
    </IconButton>
  )
  const viewMenuItems = (close: () => void) =>
    VIEW_BUTTONS.map(({ id: view, icon: Icon, labelKey }) => (
      <PopoverMenuItem
        key={view}
        onClick={() => {
          close()
          setView(view)
        }}
      >
        <Icon aria-hidden="true" />
        {t(labelKey)}
      </PopoverMenuItem>
    ))
  const savedViewsProps = {
    views: savedViews,
    activeView: activeSavedView,
    changedView: changedSavedView,
    onSaveChanges: onSaveViewChanges,
    onApply: onApplySavedView,
    onDelete: onDeleteSavedView,
    onSaveCurrentView,
  }
  const newPageButton = (
    <Button
      variant={captureButtonShown ? 'outline' : 'default'}
      // In a short row it pairs with the sort button: the same box, glyph and fill.
      className={cn(shortRow && 'ml-auto w-9 px-0 coarse:[&_svg]:size-5')}
      aria-label={t('pageBrowser.newPage')}
      onClick={() => openNewPageDialog()}
    >
      <Plus />
      <span className={cn(shortRow && 'sr-only')}>{t('pageBrowser.newPage')}</span>
    </Button>
  )
  return (
    // On a phone the header is one row, and it stays pinned while the list
    // scrolls under it (`data-sticky-search`, read by the outlet in App.tsx).
    <div className="page-browser-header space-y-2" data-sticky-search="">
      <FeaturePageHeader
        title={t('sidebar.pages')}
        actions={shortRow && !phoneLayout ? count : null}
        className="mb-4 md:mt-3"
      />
      {/* With room, `flex-wrap` lets the controls stack onto a second line
          instead of overflowing, and the search field keeps a width it can be
          typed in. The short row stays one: the search field shrinks, and the
          count, saved views and view buttons go elsewhere. */}
      <div className={cn('flex items-center gap-2', !shortRow && 'flex-wrap')}>
        <SearchInput
          ref={searchInputRef}
          // A narrow phone's field has no room for it beside the text.
          searchIcon={!phoneLayout}
          wrapperClassName={cn('flex-1', shortRow ? 'min-w-0' : 'min-w-[12rem]')}
          value={filterText}
          onChange={(e) => onFilterTextChange(e.target.value)}
          onKeyDown={onSearchKeyDown}
          aria-controls={searchListId}
          aria-activedescendant={activeRowId}
          placeholder={t('pageBrowser.searchPlaceholder')}
          aria-label={t('pageBrowser.searchPlaceholder')}
        />
        {filters}
        {showSortAndViews && (
          <>
            {!shortRow && count}
            <Select value={sortOption} onValueChange={(v) => onSortChange(v as SortOption)}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <SelectTrigger
                    // An icon button in a short row, filled like the outlined New
                    // page beside it; the chevron goes with the label.
                    className={
                      shortRow
                        ? 'w-9 justify-center bg-background px-0 dark:bg-input/30 [&>svg:last-child]:hidden'
                        : 'w-auto min-w-[7rem]'
                    }
                    aria-label={t('pageBrowser.sortLabel')}
                  >
                    {shortRow && (
                      <ArrowUpDown className="size-4 coarse:size-5" aria-hidden="true" />
                    )}
                    <span className={cn(shortRow && 'sr-only')}>
                      <SelectValue />
                    </span>
                  </SelectTrigger>
                </TooltipTrigger>
                <TooltipContent>{t('pageBrowser.sortPersistedTooltip')}</TooltipContent>
              </Tooltip>
              <SelectContent>
                <SelectItem value="alphabetical">{t('pageBrowser.sortAlphabetical')}</SelectItem>
                <SelectItem value="recent">{t('pageBrowser.sortRecent')}</SelectItem>
                <SelectItem value="created">{t('pageBrowser.sortCreated')}</SelectItem>
                <SelectItem value="recently-modified">
                  {t('pageBrowser.sortRecentlyModified')}
                </SelectItem>
                <SelectItem value="most-linked">{t('pageBrowser.sortMostLinked')}</SelectItem>
                <SelectItem value="most-content">{t('pageBrowser.sortMostContent')}</SelectItem>
              </SelectContent>
            </Select>
          </>
        )}
        {/* With no pages there is no view to save, but the saved ones stay
            reachable: a filter that matches nothing is how you leave one. */}
        {!shortRow && (showSortAndViews || savedViews.length > 0) && (
          <SavedViewsDropdown {...savedViewsProps} canSaveCurrentView={showSortAndViews} />
        )}
        {shortRow && (
          <SavedViewsDropdown
            {...savedViewsProps}
            canSaveCurrentView={showSortAndViews}
            trigger={moreTrigger}
          >
            {viewMenuItems}
          </SavedViewsDropdown>
        )}
        {newPageButton}
      </div>

      {/* The names show once the row has room for them (a container query,
          since the sidebar takes part of a tablet's width); below that the
          buttons are icons, their names visually hidden and in the tooltip. */}
      {!shortRow && (
        <div className="@container">
          <div className="flex items-center gap-1">
            {VIEW_BUTTONS.map(({ id: view, icon: Icon, labelKey }) => {
              const label = t(labelKey)
              return (
                <Tooltip key={view}>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="px-2 @sm:px-3 coarse:min-w-(--touch-target)"
                      aria-label={label}
                      onClick={() => setView(view)}
                    >
                      <Icon aria-hidden="true" />
                      <span className="sr-only @sm:not-sr-only">{label}</span>
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>{label}</TooltipContent>
                </Tooltip>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
