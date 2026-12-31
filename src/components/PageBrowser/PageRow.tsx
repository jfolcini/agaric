/**
 * `PageRow`.
 *
 * Pages-view row for one page, the same at every depth: the page's icon, if it
 * has one, and the title, then a metadata column — inbound link count
 * (`Link2`), child-block count (`List`), relative modified time — then the
 * select and bookmark controls. A page in a folder starts one step further in
 * per folder; one with pages under it has the arrow that folds them before its
 * title and their number after it.
 * Each metadata value keeps a fixed slot, so the column holds still
 * from row to row, and names itself in a tooltip and to screen readers. The
 * counts' icons are SVG in `currentColor`, not text glyphs a system may draw as
 * colour emoji.
 *
 * Inputs are typed primitive props (no objects with reference identity
 * that change across renders) so `React.memo`'s shallow compare can hit
 * across parent re-renders. Mirrors the pattern in `BlockListItem`.
 */

import { Bookmark, Link2, List, SquareDashedMousePointer } from 'lucide-react'
import type React from 'react'
import { memo, useCallback, useEffect, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'

import { DuplicateTitleCue } from '@/components/common/DuplicateTitleCue'
import { HighlightMatch } from '@/components/common/HighlightMatch'
import { NewTabTarget, type TargetMenuItem } from '@/components/common/NewTabTarget'
import { PageIcon } from '@/components/common/PageIcon'
import {
  FolderCount,
  FolderToggle,
  rowInset,
  virtualRowStyle,
} from '@/components/PageBrowser/folder-parts'
import type { PageRowMenuPage } from '@/components/PageBrowser/usePageRowMenu'
import { Checkbox } from '@/components/ui/checkbox'
import { IconButton } from '@/components/ui/icon-button'
import { listRowVariants } from '@/components/ui/list-item'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { TruncatedText } from '@/components/ui/truncated-text'
import { useIsTouch } from '@/hooks/useIsTouch'
import { usePagePrefetchIntent } from '@/hooks/usePagePrefetchIntent'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import type { ViewportObserver } from '@/hooks/useViewportObserver'
import { getAppLocaleTag } from '@/lib/date-locale'
import { formatTimestamp, ulidToDate } from '@/lib/format'
import { cn } from '@/lib/utils'

export interface PageRowProps {
  // ── Page identity ───────────────────────────────────────────────────
  pageId: string
  /** The row's own id, which the grid's `aria-activedescendant` names. */
  rowId: string
  /** Raw title — `null` falls back to the localised "Untitled" string. */
  title: string | null
  /** Trimmed filter text for the `HighlightMatch` mark. Pass `''` when
   * not filtering. */
  filterText: string
  /** What the row shows for a page in a folder: the last part of its title. */
  name: string | undefined
  /** How many folders the page is in. */
  depth: number
  /** Whether the pages under this one show; `undefined` when it has none. */
  expanded: boolean | undefined
  /** How many pages are under this one, once known. */
  folderCount: number | undefined
  /** A filter shows every folder's pages, so none folds. */
  foldDisabled: boolean

  // ── Virtualizer chrome ─────────────────────────────────────────────
  /** Virtualizer row index (data-index for the virtualizer's
   * `measureElement` ref). */
  virtualRowIndex: number
  /** Pixel offset of the virtual row — applied as a `translateY`. */
  virtualRowStart: number
  /** Ref callback passed straight to `useVirtualizer().measureElement`. */
  measureElement: ((node: Element | null) => void) | undefined

  // ── State + flags ──────────────────────────────────────────────────
  /** Flat-list index — drives `aria-selected` against `focusedIndex`. */
  pageIndex: number
  /** Index of the focused row in the parent grid; compared to
   * `pageIndex` for focus styling. */
  focusedIndex: number
  /** Whether this page is starred. Drives the star button affordance
   * and the `data-starred` attribute. */
  starred: boolean
  /** When `true`, renders the `(alias)` muted-text marker after the
   * title — used by the alias-resolver path when the filter matches via
   * a redirect, not the visible title. */
  showAliasBadge: boolean
  /**
   * Another page in this view carries the identical title. Page
   * titles are not unique (pages are ULID-keyed), and the Pages list now
   * renders every colliding page instead of dropping all but the last,
   * so two rows can read `Agaric`. Renders the page's creation date —
   * decoded from the ULID, the one property that reliably differs —
   * after the title so the rows can be told apart.
   */
  duplicateTitle: boolean

  // ── Typed metadata primitives (IPC columns) ────────
  /** Epoch-ms from `last_modified_at`. `null` renders "never". */
  lastModifiedAt: number | null
  /** The list is sorted by creation, so the age is the page's own and not its last edit's. */
  sortedByCreation: boolean
  /** Inbound link count. Zero suppresses the badge. */
  inboundLinkCount: number
  /** Descendant non-deleted block count. Zero suppresses the badge. */
  childBlockCount: number

  // ── Multi-select (#81) ───────────────────────────────────
  /** Whether this row is in the batch selection. Drives the leading
   * checkbox's checked state and the `data-selected` attribute. */
  multiSelected: boolean
  /** Some row in the list is selected. On touch a tap on the row then toggles it
   * instead of opening the page, and a phone shows the checkboxes only then. */
  selectionActive: boolean
  /** Toggle this row's batch selection (additive to the single-row
   * bookmark button). Receives the click event so the parent's
   * `useListMultiSelect.handleRowClick` can honour Shift (range) and
   * Cmd/Ctrl (toggle) modifiers. */
  onToggleMultiSelect: (pageId: string, rowId: string, e?: React.MouseEvent) => void

  // ── Handlers ───────────────────────────────────────────────────────
  /** Called when the page row is activated (click). */
  onSelect: (pageId: string, title: string) => void
  /** Called when the leading star button is clicked. */
  onToggleStar: (pageId: string) => void
  /** Folds or unfolds the pages under this one, by its title. */
  onToggleFolder: (path: string) => void
  /** What the row's menu offers beside *Open in new tab*. */
  menuItems: (page: PageRowMenuPage) => TargetMenuItem[]

  // ── Prefetch ─────────────────────────────────────────────────
  /**
   * Shared viewport-intersection observer instantiated once by the parent
   * list. Drives the touch-only prefetch fallback — this row schedules
   * a speculative prefetch as it scrolls within `rootMargin` of the
   * viewport, in place of the hover intent touch devices never fire.
   */
  viewport: ViewportObserver
}

// ── Relative-time helper ────────────────────────────────────────────

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

const AGE_UNITS: readonly (readonly [Intl.RelativeTimeFormatUnit, number])[] = [
  ['year', 365 * DAY_MS],
  ['month', 30 * DAY_MS],
  ['week', 7 * DAY_MS],
  ['day', DAY_MS],
  ['hour', HOUR_MS],
  ['minute', MINUTE_MS],
]

/**
 * How long ago a page changed, in short, as the app's language writes it:
 * "3 days ago", "il y a 3 j", "now". '' without a date.
 */
export function formatRelativeShort(
  // `lastModifiedAt` is INTEGER epoch-ms; still accept ISO
  // strings for any other caller.
  value: string | number | null,
  now: number = Date.now(),
): string {
  if (!value) return ''
  const t = typeof value === 'number' ? value : Date.parse(value)
  if (Number.isNaN(t)) return ''
  const diff = Math.max(0, now - t)
  const [unit, ms] = AGE_UNITS.find(([, size]) => diff >= size) ?? ['second', Infinity]
  const words = new Intl.RelativeTimeFormat(getAppLocaleTag(), {
    // "in 0 seconds" is "now"; a day is a span of 24 hours here, never "yesterday".
    numeric: unit === 'second' ? 'auto' : 'always',
    // Not `narrow`: in French that writes "-3 j".
    style: 'short',
  })
  return words.format(-Math.floor(diff / ms), unit)
}

/** One metadata value: shown short, named in full in a tooltip and to screen readers. */
function MetadataValue({
  label,
  children,
  className,
  ...props
}: React.ComponentProps<'span'> & { label: string }): React.ReactElement {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className={cn('inline-flex items-center', className)} {...props}>
          <span aria-hidden="true" className="inline-flex items-center gap-1">
            {children}
          </span>
          <span className="sr-only">{label}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

/** A metadata column's fixed width, so a value's absence or length moves no other column. */
const METADATA_SLOT = 'flex w-12 shrink-0 justify-end'

/** The age's, which holds "vor 11 Monaten". On a phone it is the only column, so its text sets it. */
const AGE_SLOT = 'flex w-24 shrink-0 justify-end whitespace-nowrap max-sm:w-auto'

/**
 * A press just beside the row's checkbox or bookmark would open the page. With a mouse each takes
 * more than its own size, by insets it sets itself; on touch the primitives see to that.
 */
const MOUSE_PRESS_AREA =
  "not-coarse:relative not-coarse:before:absolute not-coarse:before:content-['']"

/** When the page was last edited, or created where the list is sorted by that. */
function PageAge({
  pageId,
  lastModifiedAt,
  sortedByCreation,
}: Pick<PageRowProps, 'pageId' | 'lastModifiedAt' | 'sortedByCreation'>): React.ReactElement {
  const { t } = useTranslation()
  const created = sortedByCreation ? ulidToDate(pageId)?.getTime() : undefined
  const relative = formatRelativeShort(created ?? lastModifiedAt) || t('pageBrowser.metadata.never')
  return (
    <MetadataValue
      data-metadata-relative
      className={AGE_SLOT}
      label={
        created === undefined
          ? t('pageBrowser.metadata.lastModified', { relative })
          : t('metadata.created', { date: formatTimestamp(created, 'date') })
      }
    >
      {relative}
    </MetadataValue>
  )
}

function PageRowInner(props: PageRowProps): React.ReactElement {
  const { t } = useTranslation()
  const {
    pageId,
    rowId,
    title: rawTitle,
    filterText,
    name,
    depth,
    expanded,
    folderCount,
    foldDisabled,
    virtualRowIndex,
    virtualRowStart,
    measureElement,
    pageIndex,
    focusedIndex,
    starred,
    showAliasBadge,
    duplicateTitle,
    lastModifiedAt,
    sortedByCreation,
    inboundLinkCount,
    childBlockCount,
    multiSelected,
    selectionActive,
    onToggleMultiSelect,
    onSelect,
    onToggleStar,
    onToggleFolder,
    menuItems,
    viewport,
  } = props

  const title = rawTitle ?? t('pageBrowser.untitled')
  const shownName = name ?? title
  const trimmedFilter = filterText.trim()
  const focused = focusedIndex === pageIndex
  const isFolder = expanded !== undefined

  // Hover/focus + viewport-approach prefetch intent, sharing one
  // dwell timer (both trigger sources debounce onto the same schedule/cancel
  // pair, so a hover AND a viewport-entry for the same row within the dwell
  // window still fire at most one prefetch).
  const prefetchIntent = usePagePrefetchIntent()

  // Mobile/no-hover fallback: mirrors the `SortableBlockWrapper`
  // per-id subscription pattern against the SAME shared `viewport` instance
  // (one IntersectionObserver for the whole list, not one per row). When
  // this row's page comes within `rootMargin` of the viewport, schedule the
  // dwell-debounced prefetch; leaving the margin cancels a still-pending one
  // (a fast scroll-past must not fire N prefetches for rows never lingered
  // on). Touch only: on a hover device the visible rows would fill
  // the prefetch cap on every open and drop the hover intent that predicts
  // the click.
  const isTouch = useIsTouch()
  const offscreen = useSyncExternalStore(
    useCallback((onChange) => viewport.subscribe(rowId, onChange), [viewport, rowId]),
    () => viewport.isOffscreen(rowId),
  )
  useEffect(() => {
    if (!isTouch) return
    if (offscreen) {
      prefetchIntent.cancel()
    } else {
      prefetchIntent.schedule(pageId)
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `prefetchIntent`'s `schedule`/`cancel` are identity-stable for the hook's lifetime (`useDebouncedCallback`)
  }, [isTouch, offscreen, pageId])

  const observeRef = useCallback(
    (el: HTMLElement | null) => {
      viewport.createObserveRef(rowId)(el)
      measureElement?.(el)
    },
    [viewport, rowId, measureElement],
  )

  // On a phone the row shows no checkbox until something is selected: *Select*
  // in the row's menu starts it, and the batch toolbar that appears carries
  // bookmark and delete.
  const phoneLayout = usePhoneLayout()
  const touchSelect = isTouch && phoneLayout
  const starLabel = starred ? t('pageBrowser.removeBookmark') : t('pageBrowser.addBookmark')
  const items = menuItems({ id: pageId, title: rawTitle ?? '', starred, holdsPages: isFolder })
  if (touchSelect && !multiSelected) {
    items.unshift({
      icon: <SquareDashedMousePointer />,
      label: t('pageBrowser.rowMenu.select'),
      onSelect: () => onToggleMultiSelect(pageId, rowId),
    })
  }

  return (
    <NewTabTarget
      pageId={pageId}
      title={title}
      items={items}
      newTabFirst
      menuTitle={t('pageHeader.pageActions')}
    >
      <div
        // Stable id so the grid container's `aria-activedescendant`
        // can point at this row when keyboard nav lands on it.
        id={rowId}
        data-index={virtualRowIndex}
        ref={observeRef}
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- CSS-grid row inside role="grid"; a real <tr> needs a <table> and breaks the flex layout
        role="row"
        aria-selected={focused}
        data-page-item
        data-starred={starred}
        data-selected={multiSelected}
        tabIndex={-1}
        // Hover intent anywhere on the row; the inner title button
        // carries the matching onFocus/onBlur (it's the actual focusable
        // element for keyboard nav).
        onMouseEnter={() => prefetchIntent.schedule(pageId)}
        onMouseLeave={prefetchIntent.cancel}
        className={cn(
          listRowVariants({ selected: multiSelected, className: 'w-full text-left text-sm' }),
          touchSelect && 'select-none [-webkit-touch-callout:none]',
          focused && 'list-cursor',
        )}
        style={virtualRowStyle(virtualRowStart)}
      >
        {/* oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- gridcell focus is delegated to the title button, which names the cell; CSS-grid cell would break as a <td> without a <table> */}
        <div role="gridcell" className="flex flex-1 items-center self-stretch min-w-0">
          {isFolder && (
            <FolderToggle
              expanded={expanded}
              disabled={foldDisabled}
              depth={depth}
              // 44 px wide for a finger too: in no folder it covers the first of the
              // title, as the row's left has no room for more.
              className={cn(
                depth === 0 &&
                  'coarse:relative coarse:z-1 coarse:-mr-4 coarse:min-w-(--touch-target)',
              )}
              aria-label={t('pageTree.pagesIn', { path: title })}
              onClick={() => onToggleFolder(title)}
            />
          )}
          <button
            type="button"
            // Over the row's padding, so a press anywhere on the row's height is on it.
            className={cn(
              'page-browser-item -my-2.5 -mr-1.5 flex flex-1 min-w-0 items-center self-stretch gap-3 border-none bg-transparent py-2.5 pr-1.5 text-left text-sm cursor-pointer focus-ring-visible focus-visible:-outline-offset-3',
              !isFolder && '-ml-3',
            )}
            style={isFolder ? undefined : { paddingLeft: rowInset(depth) }}
            onClick={(e) => {
              const selects = e.ctrlKey || e.metaKey || e.shiftKey || (isTouch && selectionActive)
              if (selects) onToggleMultiSelect(pageId, rowId, e)
              else onSelect(pageId, title)
            }}
            // Keyboard focus intent (mirrors the row's hover intent
            // above); this button is the row's actual focusable element.
            onFocus={() => prefetchIntent.schedule(pageId)}
            onBlur={prefetchIntent.cancel}
          >
            <span className="flex items-center gap-2 min-w-0">
              <PageIcon pageId={pageId} />
              <TruncatedText
                text={shownName}
                className="page-browser-item-title"
                data-page-title={title}
              >
                <HighlightMatch text={shownName} filterText={trimmedFilter} />
                {showAliasBadge && (
                  <span className="alias-badge text-xs text-muted-foreground">(alias)</span>
                )}
                {duplicateTitle && <DuplicateTitleCue pageId={pageId} className="ml-2" />}
              </TruncatedText>
              {isFolder && <FolderCount count={folderCount} />}
            </span>
            <span
              data-page-metadata
              className="ml-auto flex shrink-0 items-center gap-2 text-xs text-muted-foreground tabular-nums"
            >
              <span className={cn(METADATA_SLOT, 'max-sm:hidden')}>
                {inboundLinkCount > 0 && (
                  <MetadataValue
                    data-metadata-inbound
                    label={t('pageBrowser.metadata.inbound', { count: inboundLinkCount })}
                  >
                    {inboundLinkCount}
                    <Link2 className="size-3.5" />
                  </MetadataValue>
                )}
              </span>
              <span className={cn(METADATA_SLOT, 'max-sm:hidden')}>
                {childBlockCount > 0 && (
                  <MetadataValue
                    data-metadata-children
                    label={t('pageBrowser.metadata.children', { count: childBlockCount })}
                  >
                    {childBlockCount}
                    <List className="size-3.5" />
                  </MetadataValue>
                )}
              </span>
              <PageAge
                pageId={pageId}
                lastModifiedAt={lastModifiedAt}
                sortedByCreation={sortedByCreation}
              />
            </span>
          </button>
        </div>
        {/* #81 / batch-selection checkbox: the entry point into selection mode,
          visible on hover / focus / when checked. It follows the title, so the
          title starts at the row's padding (#7040 D2). On a touch phone it shows
          only once something is selected; the row's menu is the entry there. */}
        <div
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- gridcell focus is delegated to the inner checkbox; CSS-grid cell would break as a <td> without a <table>
          role="gridcell"
          // The checkbox's 44 px box lies over the row's padding: showing it grows no row.
          className={cn(
            'flex shrink-0 items-center coarse:-my-2.5',
            touchSelect && !selectionActive && 'hidden',
          )}
        >
          <Checkbox
            checked={multiSelected}
            onClick={(e) => onToggleMultiSelect(pageId, rowId, e)}
            aria-label={`${t('pageBrowser.select.toggle')} ${title}`}
            data-testid={`page-select-${pageId}`}
            className={cn(
              'shrink-0 not-coarse:before:-inset-x-2 not-coarse:before:-inset-y-3.5',
              MOUSE_PRESS_AREA,
              !multiSelected && 'hover-reveal',
            )}
          />
        </div>
        <div
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- gridcell focus is delegated to inner action buttons; CSS-grid cell would break as a <td> without a <table>
          role="gridcell"
          className={cn('flex shrink-0 items-center gap-1', touchSelect && 'hidden')}
        >
          <IconButton
            variant="ghost"
            size="icon-xs"
            tooltip={starLabel}
            ariaLabel={`${starLabel} ${title}`}
            className={cn(
              'star-toggle shrink-0 touch-target hover-reveal focus-visible:-outline-offset-3 text-muted-foreground hover:text-star data-[starred=true]:opacity-100 data-[starred=true]:text-star',
              'not-coarse:before:-inset-x-1 not-coarse:before:-inset-y-2.5',
              MOUSE_PRESS_AREA,
            )}
            data-starred={starred}
            onClick={() => onToggleStar(pageId)}
          >
            <Bookmark fill={starred ? 'currentColor' : 'none'} />
          </IconButton>
        </div>
      </div>
    </NewTabTarget>
  )
}

/**
 * Memoised `PageRow`. All props are primitives (or stable
 * callbacks/refs from the parent) so the default shallow compare hits
 * across parent re-renders.
 */
export const PageRow = memo(PageRowInner)
PageRow.displayName = 'PageRow'
