/**
 * `PageRow`.
 *
 * Pages-view leaf row for one page: the title, with the first property-flag
 * badge (if any) beside it, then a metadata column — inbound link count
 * (`Link2`), child-block count (`List`), relative modified time — then the
 * select, bookmark and delete controls. The title, or the page's icon before it,
 * starts at the row's padding.
 * Each metadata value keeps a fixed slot, so the column holds still
 * from row to row, and names itself in a tooltip and to screen readers. The
 * counts' icons are SVG in `currentColor`, not text glyphs a system may draw as
 * colour emoji.
 *
 * Inputs are typed primitive props (no objects with reference identity
 * that change across renders) so `React.memo`'s shallow compare can hit
 * across parent re-renders. Mirrors the pattern in `BlockListItem`.
 */

import { Bookmark, Link2, List, Trash2 } from 'lucide-react'
import type React from 'react'
import { memo, useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'

import { DuplicateTitleCue } from '@/components/common/DuplicateTitleCue'
import { HighlightMatch } from '@/components/common/HighlightMatch'
import { NewTabTarget } from '@/components/common/NewTabTarget'
import { PageIcon } from '@/components/common/PageIcon'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { listRowVariants } from '@/components/ui/list-item'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { TruncatedText } from '@/components/ui/truncated-text'
import { useIsTouch } from '@/hooks/useIsTouch'
import { useLongPress } from '@/hooks/useLongPress'
import { usePagePrefetchIntent } from '@/hooks/usePagePrefetchIntent'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import type { ViewportObserver } from '@/hooks/useViewportObserver'
import { cn } from '@/lib/utils'

export interface PageRowProps {
  // ── Page identity ───────────────────────────────────────────────────
  /** Stable page id — drives `id="page-row-…"` and the focused-row aria
   * activedescendant link. */
  pageId: string
  /** Raw title — `null` falls back to the localised "Untitled" string. */
  title: string | null
  /** Trimmed filter text for the `HighlightMatch` mark. Pass `''` when
   * not filtering. */
  filterText: string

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
  /** When `true`, disables the delete button (parent is mid-delete). */
  deleting: boolean
  /**
   * Another page in this view carries the identical title. Page
   * titles are not unique (pages are ULID-keyed), and the Pages tree now
   * renders every colliding page instead of dropping all but the last,
   * so two rows can read `Agaric`. Renders the page's creation date —
   * decoded from the ULID, the one property that reliably differs —
   * after the title so the rows can be told apart.
   */
  duplicateTitle: boolean

  // ── Typed metadata primitives (IPC columns) ────────
  /** Epoch-ms from `last_modified_at`. `null` renders "never". */
  lastModifiedAt: number | null
  /** Inbound link count. Zero suppresses the badge. */
  inboundLinkCount: number
  /** Descendant non-deleted block count. Zero suppresses the badge. */
  childBlockCount: number
  /** Page itself carries `block_tags`. */
  hasTags: boolean
  /** Some descendant has a non-null `todo_state`. */
  hasTodo: boolean
  /** Some descendant has a non-null `scheduled_date`. */
  hasScheduled: boolean
  /** Some descendant has a non-null `due_date`. */
  hasDue: boolean

  // ── Multi-select (#81) ───────────────────────────────────
  /** Whether this row is in the batch selection. Drives the leading
   * checkbox's checked state and the `data-selected` attribute. */
  multiSelected: boolean
  /** Some row in the list is selected. On a touch phone the checkboxes show only
   * then, and on a touch phone a tap on the row toggles it instead of
   * opening the page. */
  selectionActive: boolean
  /** Toggle this row's batch selection (additive to the single-row
   * star/delete flow). Receives the click event so the parent's
   * `useListMultiSelect.handleRowClick` can honour Shift (range) and
   * Cmd/Ctrl (toggle) modifiers. */
  onToggleMultiSelect: (pageId: string, e: React.MouseEvent) => void

  // ── Handlers ───────────────────────────────────────────────────────
  /** Called when the page row is activated (click). */
  onSelect: (pageId: string, title: string) => void
  /** Called when the leading star button is clicked. */
  onToggleStar: (pageId: string) => void
  /** Called when the trailing delete button is clicked. `null` clears
   * the parent's dialog target. */
  onDeleteRequest: (target: { id: string; name: string } | null) => void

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
//
// Sticks to pure JS so the helper is tree-shake-friendly and has zero
// locale state. The format intentionally matches the design mock-up:
// `now`, `2m`, `3h`, `5d`, `2w`, `4mo`, `2y`. Inputs are ISO strings
// straight off the IPC; `null` collapses to the localised `never`
// string at render time (handled by the caller).
const SECOND_MS = 1000
const MINUTE_MS = 60 * SECOND_MS
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS
const WEEK_MS = 7 * DAY_MS
const MONTH_MS = 30 * DAY_MS
const YEAR_MS = 365 * DAY_MS

/**
 * Compact relative-time formatter. Pure — only reads `Date.now()`. Not
 * locale-aware (the design mock uses ASCII shorthand) so this stays
 * outside the i18n catalog.
 *
 * Exported for the test file's deterministic assertions; callers should
 * not import it elsewhere.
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
  if (diff < MINUTE_MS) return 'now'
  if (diff < HOUR_MS) return `${Math.floor(diff / MINUTE_MS)}m`
  if (diff < DAY_MS) return `${Math.floor(diff / HOUR_MS)}h`
  if (diff < WEEK_MS) return `${Math.floor(diff / DAY_MS)}d`
  if (diff < MONTH_MS) return `${Math.floor(diff / WEEK_MS)}w`
  if (diff < YEAR_MS) return `${Math.floor(diff / MONTH_MS)}mo`
  return `${Math.floor(diff / YEAR_MS)}y`
}

const rowStyle = (start: number): React.CSSProperties => ({
  position: 'absolute',
  top: 0,
  left: 0,
  width: '100%',
  transform: `translateY(${start}px)`,
})

interface PropertyFlagBadgeProps {
  /** Stable, locale-independent token — used as `data-page-flag` so
   * integration tests and CSS hooks key off the same string regardless
   * of the active locale. */
  token: 'tags' | 'todos' | 'scheduled' | 'due'
  /** Rendered text — already passed through i18n. */
  label: string
}

function PropertyFlagBadge({ token, label }: PropertyFlagBadgeProps): React.ReactElement {
  return (
    <Badge
      tone="outline"
      size="compact"
      data-page-flag={token}
      // Mobile: hide the property-flag badges on narrow rows so the page
      // title (which truncates) keeps usable width instead of collapsing to a
      // few characters. Counts + flags return at `sm`+; the short relative-time
      // stays.
      className="text-muted-foreground max-sm:hidden"
    >
      #{label}
    </Badge>
  )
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

/** Build the ordered list of flag tokens a page carries; the row renders
 * the first. Pure — exported only so the test file can assert against the
 * same allowlist without depending on render output. */
export function collectFlagTokens(props: {
  hasTags: boolean
  hasTodo: boolean
  hasScheduled: boolean
  hasDue: boolean
}): Array<'tags' | 'todos' | 'scheduled' | 'due'> {
  const out: Array<'tags' | 'todos' | 'scheduled' | 'due'> = []
  if (props.hasTags) out.push('tags')
  if (props.hasTodo) out.push('todos')
  if (props.hasScheduled) out.push('scheduled')
  if (props.hasDue) out.push('due')
  return out
}

function PageRowInner(props: PageRowProps): React.ReactElement {
  const { t } = useTranslation()
  const {
    pageId,
    title: rawTitle,
    filterText,
    virtualRowIndex,
    virtualRowStart,
    measureElement,
    pageIndex,
    focusedIndex,
    starred,
    showAliasBadge,
    deleting,
    duplicateTitle,
    lastModifiedAt,
    inboundLinkCount,
    childBlockCount,
    hasTags,
    hasTodo,
    hasScheduled,
    hasDue,
    multiSelected,
    selectionActive,
    onToggleMultiSelect,
    onSelect,
    onToggleStar,
    onDeleteRequest,
    viewport,
  } = props

  const title = rawTitle ?? t('pageBrowser.untitled')
  const trimmedFilter = filterText.trim()
  const focused = focusedIndex === pageIndex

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
    useCallback((onChange) => viewport.subscribe(pageId, onChange), [viewport, pageId]),
    () => viewport.isOffscreen(pageId),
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
      viewport.createObserveRef(pageId)(el)
      measureElement?.(el)
    },
    [viewport, pageId, measureElement],
  )

  // On a phone the row shows no checkbox until something is selected: a long
  // press selects it (Material's list multi-select), and the batch toolbar
  // that appears carries bookmark and delete. The release after the hold is
  // no tap: its click would land on whatever is then under the finger, the
  // toolbar included.
  const phoneLayout = usePhoneLayout()
  const touchSelect = isTouch && phoneLayout
  const pressRef = useRef<React.PointerEvent | null>(null)
  const heldRef = useRef(false)
  const longPress = useLongPress({
    onLongPress: () => {
      if (!pressRef.current) return
      heldRef.current = true
      onToggleMultiSelect(pageId, pressRef.current)
    },
  })
  const longPressProps = touchSelect
    ? {
        ...longPress,
        onPointerDown: (e: React.PointerEvent) => {
          heldRef.current = false
          pressRef.current = e
          longPress.onPointerDown(e)
        },
        onTouchEnd: (e: React.TouchEvent) => {
          if (heldRef.current) e.preventDefault()
        },
        onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
      }
    : {}

  const relative = formatRelativeShort(lastModifiedAt)
  const relativeLabel = relative === '' ? t('pageBrowser.metadata.never') : relative
  const firstFlag = collectFlagTokens({ hasTags, hasTodo, hasScheduled, hasDue })[0]

  return (
    <div
      // Stable id so the grid container's `aria-activedescendant`
      // can point at this row when keyboard nav lands on it.
      id={`page-row-${pageId}`}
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
      {...longPressProps}
      className={cn(
        listRowVariants({ className: 'w-full text-left text-sm' }),
        touchSelect && 'select-none [-webkit-touch-callout:none]',
        focused && 'list-cursor',
      )}
      style={rowStyle(virtualRowStart)}
    >
      {/* oxlint-disable-next-line jsx-a11y/prefer-tag-over-role, jsx-a11y/control-has-associated-label -- gridcell focus is delegated to the title button, which names the cell (the lint cannot see through `NewTabTarget`); CSS-grid cell would break as a <td> without a <table> */}
      <div role="gridcell" className="flex flex-1 items-center self-stretch min-w-0">
        <NewTabTarget pageId={pageId} title={title}>
          <button
            type="button"
            // Over the row's padding, so a press anywhere on the row's height is on it.
            className="page-browser-item -my-2.5 -mr-1.5 -ml-3 flex flex-1 min-w-0 items-center self-stretch gap-3 border-none bg-transparent py-2.5 pr-1.5 pl-3 text-left text-sm cursor-pointer focus-ring-visible focus-visible:-outline-offset-3"
            onClick={(e) => {
              const selects =
                e.ctrlKey || e.metaKey || e.shiftKey || (touchSelect && selectionActive)
              if (selects) onToggleMultiSelect(pageId, e)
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
                text={title}
                className="page-browser-item-title"
                data-page-title={title}
              >
                <HighlightMatch text={title} filterText={trimmedFilter} />
                {showAliasBadge && (
                  <span className="alias-badge text-xs text-muted-foreground">(alias)</span>
                )}
                {duplicateTitle && <DuplicateTitleCue pageId={pageId} className="ml-2" />}
              </TruncatedText>
              {firstFlag && (
                <PropertyFlagBadge token={firstFlag} label={t(FLAG_LABEL_KEY[firstFlag])} />
              )}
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
              <MetadataValue
                data-metadata-relative
                className={METADATA_SLOT}
                label={t('pageBrowser.metadata.lastModified', { relative: relativeLabel })}
              >
                {relativeLabel}
              </MetadataValue>
            </span>
          </button>
        </NewTabTarget>
      </div>
      {/* #81 / batch-selection checkbox: the entry point into selection mode,
          visible on hover / focus / when checked. It follows the title, so the
          title starts at the row's padding (#7040 D2). On a touch phone it shows
          only once something is selected; the long press is the entry there. */}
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
          onClick={(e) => {
            e.stopPropagation()
            onToggleMultiSelect(pageId, e)
          }}
          aria-label={t('pageBrowser.select.toggle')}
          data-testid={`page-select-${pageId}`}
          className={cn('shrink-0', !multiSelected && 'hover-reveal')}
        />
      </div>
      <div
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- gridcell focus is delegated to inner action buttons; CSS-grid cell would break as a <td> without a <table>
        role="gridcell"
        className={cn('flex shrink-0 items-center gap-1', touchSelect && 'hidden')}
      >
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={starred ? t('pageBrowser.removeBookmark') : t('pageBrowser.addBookmark')}
          className="star-toggle shrink-0 touch-target hover-reveal focus-visible:-outline-offset-3 text-muted-foreground hover:text-star data-[starred=true]:opacity-100 data-[starred=true]:text-star"
          data-starred={starred}
          onClick={(e) => {
            e.stopPropagation()
            onToggleStar(pageId)
          }}
        >
          <Bookmark fill={starred ? 'currentColor' : 'none'} />
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t('pageBrowser.deleteButton')}
          className="shrink-0 touch-target hover-reveal focus-visible:-outline-offset-3 text-muted-foreground hover:text-destructive active:text-destructive active:scale-95"
          disabled={deleting}
          onClick={(e) => {
            e.stopPropagation()
            onDeleteRequest({ id: pageId, name: title })
          }}
        >
          <Trash2 />
        </Button>
      </div>
    </div>
  )
}

/**
 * Statically-known i18n keys for each flag token. Keeping the lookup
 * table inline (vs. computing `propertyTag${Capitalised}` at render
 * time) means i18next's missing-key dev warning fires correctly if
 * someone removes a key from the catalog, and the bundle's static
 * key-extraction step (when we add one) can see them.
 */
const FLAG_LABEL_KEY: Record<'tags' | 'todos' | 'scheduled' | 'due', string> = {
  tags: 'pageBrowser.metadata.propertyTag',
  todos: 'pageBrowser.metadata.propertyTodo',
  scheduled: 'pageBrowser.metadata.propertyScheduled',
  due: 'pageBrowser.metadata.propertyDue',
}

/**
 * Memoised `PageRow`. All props are primitives (or stable
 * callbacks/refs from the parent) so the default shallow compare hits
 * across parent re-renders.
 */
export const PageRow = memo(PageRowInner)
PageRow.displayName = 'PageRow'
