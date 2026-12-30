/**
 * Breadcrumb — design-system primitive for hierarchical wayfinding.
 *
 * Single source of truth for breadcrumb UI across the app. Used by
 * `BlockZoomBar` (zoomed block trail) and `PageHeader`'s namespace breadcrumb
 * For `/`-separated page titles.
 *
 * Structure:
 * - `<nav role="navigation" aria-label>` wrapping `<div role="toolbar">`.
 *   (`<ol role="toolbar">` would re-open the axe `listitem` violation —
 *   overriding `<ol>`'s implicit `list` role strips the listitem context
 *   from `<li>` children.)
 * - `aria-current="page"` on the final crumb (rendered as a non-clickable
 *   span — the user is already there). `"page"` is the conventional ARIA
 *   value for breadcrumb final segments.
 * - Per-crumb truncation: intermediate crumbs `max-w-[160px]`, final
 *   `max-w-[280px]`.
 * - Overflow: when more than `OVERFLOW_THRESHOLD` (5) crumbs exist, middle
 *   crumbs collapse into a `…` Radix `Popover` (per AGENTS.md — never custom
 *   dropdowns).
 * - 44 px touch hit-area on the toolbar via
 *   `coarse:min-h-(--touch-target)` + `coarse:py-2`,
 *   not by stretching every crumb. The desktop `min-h-6` (24 px) on its own
 *   would only reach 40 px under the touch padding (24 + 2×8); bumping
 *   `min-h` to `11` (44 px) on touch-coarse hits the AGENTS.md mandate
 *   exactly. Matches the density of the tab bar / filter-pill row.
 *
 * Keyboard navigation:
 * - ArrowLeft / ArrowRight move focus across breadcrumb buttons.
 * - Home / End jump to the first / last button.
 * - The container has `role="toolbar"` so AT announces the grouping.
 * - Inside the overflow popover: the list is a `role="menu"` per the
 *   APG menu pattern — focus moves to the first `menuitem` on open, and
 *   ArrowDown / ArrowUp (wrapping) + Home / End rove focus across the
 *   menuitems (the toolbar's roving handler only queries
 *   `data-breadcrumb-crumb`, so the portaled popover needs its own).
 *
 * Tokens: only `--muted-foreground` / `--foreground` from `index.css`. No
 * hardcoded Tailwind colour classes (AGENTS.md anti-pattern).
 *
 * ── Principled deviation from AGENTS.md "Mandatory patterns" ──────────────
 *
 * Interactive controls take the 3px `focus-ring-visible` ring. This file
 * deliberately deviates for the breadcrumb crumb buttons — they render with
 * `focus-visible:underline` + `focus-visible:outline-hidden` instead of the
 * form-control ring. The ring rule applies to interactive form controls
 * (Button, Input, Select); breadcrumb crumbs are wayfinding text-links and the
 * conventional focus indicator for a text-link is an underline, not a 3 px
 * ring. Pairing this with the underline hover treatment makes the trail read as
 * a path of links rather than a button bar. The popover's interior menu items
 * keep the standard form-control ring (they are inside a menu surface, not on
 * the trail).
 *
 * Text-link crumb segments keep `focus-visible:underline`.
 * Icon-only triggers (`BreadcrumbHome`, `OverflowPopover`) use the standard
 * `focus-ring-visible` treatment because the underline rule
 * has no visible effect on a single icon glyph (no glyph baseline to decorate;
 * hover- and focus-state would be invisible). Icon buttons additionally get a
 * subtle hover-chip (`hover:bg-accent/40 rounded-sm`) consistent with other
 * small icon-button conventions in the design system.
 */

import { ChevronRight, Home, MoreHorizontal } from 'lucide-react'
import type * as React from 'react'
import { Fragment, useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { menuRowVariants } from '@/components/ui/menu-row'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { TruncatedText } from '@/components/ui/truncated-text'
import { delegatedMiddleClickProps } from '@/hooks/useOpenInBackgroundTab'
import { cn } from '@/lib/utils'

/** Items above this count collapse middle crumbs into the overflow popover. */
const OVERFLOW_THRESHOLD = 5

export interface BreadcrumbCrumb {
  /** Stable react key — typically a block / page id. */
  id: string
  /** Plain-text label. Caller is responsible for stripping markdown markup. */
  label: string
  /** Click handler. Omit (or `undefined`) to render a non-clickable crumb. */
  onSelect?: ((e: React.MouseEvent) => void) | undefined
  /** What a middle click does, where the crumb opens a page. */
  onOpenInTab?: (() => void) | undefined
  /** Forwarded to `data-breadcrumb-crumb` for test selectors. Defaults to `id`. */
  testId?: string | undefined
  /** Additional `data-*` attributes forwarded onto the rendered element. */
  dataAttributes?: Record<string, string> | undefined
}

export interface BreadcrumbHomeConfig {
  onClick: () => void
  /** Accessible name for the icon-only home button (i18n). */
  ariaLabel: string
  /** Shown in place of the house. */
  icon?: React.ReactNode
  /** Forwarded to `data-breadcrumb-crumb` on the home button. */
  testId?: string | undefined
  /** Additional `data-*` attributes forwarded onto the home button. */
  dataAttributes?: Record<string, string> | undefined
}

export interface BreadcrumbProps {
  /**
   * Items in left-to-right order. The final item is rendered as the active
   * step (`aria-current="page"`, non-clickable), unless `endsAtParent`.
   */
  items: readonly BreadcrumbCrumb[]
  /** The items leave out what is on screen, so the final one is a link as well. */
  endsAtParent?: boolean | undefined
  /** aria-label for the `<nav>` and `<div role="toolbar">` (i18n). */
  ariaLabel: string
  /** Optional Home icon rendered as the leading item. */
  home?: BreadcrumbHomeConfig | undefined
  /** Forwarded to the `<nav>` wrapper. */
  className?: string | undefined
  /**
   * Accessible label for the overflow `…` popover trigger (i18n).
   * Defaults to `t('breadcrumb.showHidden')`.
   */
  overflowAriaLabel?: string | undefined
}

// Text-link styling for non-active crumbs (no rounded pill, no
// hover-bg, no focus ring). See the file's top doc comment for the rationale
// behind the focus-style deviation from AGENTS.md.
const itemButtonClass = cn(
  'inline-flex min-w-0 max-w-[160px] items-center text-muted-foreground transition-colors hover:underline focus-visible:underline focus-visible:outline-hidden',
)

const itemActiveClass = cn(
  'inline-flex min-w-0 max-w-[280px] items-center font-medium text-foreground',
)

// Icon-only triggers (Home, overflow `…`) get the standard 3 px form-control
// focus ring + a subtle hover-chip — see the file's top doc comment for the
// icon-vs-text-link split rationale.
const homeButtonClass = cn(
  'inline-flex shrink-0 items-center justify-center rounded-sm p-1',
  'text-muted-foreground transition-colors',
  'hover:bg-accent/40 hover:text-foreground',
  'focus-visible:bg-accent/60 focus-visible:text-foreground',
  'focus-ring-visible',
)

const overflowTriggerClass = cn(
  'inline-flex shrink-0 items-center justify-center rounded-sm p-1',
  'text-muted-foreground transition-colors',
  'hover:bg-accent/40 hover:text-foreground',
  'focus-visible:bg-accent/60 focus-visible:text-foreground',
  'focus-ring-visible',
)

export function BreadcrumbSeparator({
  className,
}: {
  className?: string | undefined
}): React.ReactElement {
  return (
    <ChevronRight
      aria-hidden="true"
      data-slot="breadcrumb-separator"
      className={cn('h-3 w-3 shrink-0 text-muted-foreground/50', className)}
    />
  )
}
BreadcrumbSeparator.displayName = 'BreadcrumbSeparator'

export interface BreadcrumbHomeProps {
  onClick: () => void
  ariaLabel: string
  icon?: React.ReactNode
  testId?: string | undefined
  className?: string | undefined
  dataAttributes?: Record<string, string> | undefined
}

export function BreadcrumbHome({
  onClick,
  ariaLabel,
  icon,
  testId,
  className,
  dataAttributes,
}: BreadcrumbHomeProps): React.ReactElement {
  return (
    <div className="flex shrink-0 items-center" data-slot="breadcrumb-home">
      <button
        type="button"
        data-breadcrumb-crumb={testId ?? 'home'}
        {...(dataAttributes ?? {})}
        className={cn(homeButtonClass, className)}
        onClick={onClick}
        aria-label={ariaLabel}
      >
        {icon ?? <Home className="h-3.5 w-3.5" aria-hidden="true" />}
      </button>
    </div>
  )
}
BreadcrumbHome.displayName = 'BreadcrumbHome'

export interface BreadcrumbItemProps {
  label: string
  /** When true, renders as a non-clickable span with `aria-current="page"`. */
  isActive: boolean
  onSelect?: BreadcrumbCrumb['onSelect']
  onOpenInTab?: BreadcrumbCrumb['onOpenInTab']
  testId?: string | undefined
  className?: string | undefined
  dataAttributes?: Record<string, string> | undefined
}

export function BreadcrumbItem({
  label,
  isActive,
  onSelect,
  onOpenInTab,
  testId,
  className,
  dataAttributes,
}: BreadcrumbItemProps): React.ReactElement {
  if (isActive) {
    return (
      <div className="flex min-w-0 items-center" data-slot="breadcrumb-item">
        <span
          aria-current="page"
          {...(testId !== undefined ? { 'data-breadcrumb-crumb': testId } : {})}
          {...(dataAttributes ?? {})}
          className={cn(itemActiveClass, className)}
        >
          <TruncatedText>{label}</TruncatedText>
        </span>
      </div>
    )
  }
  return (
    <div className="flex min-w-0 items-center" data-slot="breadcrumb-item">
      <button
        type="button"
        {...(testId !== undefined ? { 'data-breadcrumb-crumb': testId } : {})}
        {...(dataAttributes ?? {})}
        className={cn(itemButtonClass, className)}
        onClick={onSelect}
        {...delegatedMiddleClickProps(() => onOpenInTab)}
      >
        <TruncatedText>{label}</TruncatedText>
      </button>
    </div>
  )
}
BreadcrumbItem.displayName = 'BreadcrumbItem'

interface OverflowPopoverProps {
  items: readonly BreadcrumbCrumb[]
  ariaLabel: string
}

function OverflowPopover({ items, ariaLabel }: OverflowPopoverProps): React.ReactElement {
  const [open, setOpen] = useState(false)
  // Perf 18: avoid an inline arrow per item in `.map()` (defeats memoization
  // of the popover content on every re-render). We use event delegation:
  // a single stable `onClick` lives on the list container, reads the
  // `data-breadcrumb-overflow-item` attribute already on each button, looks
  // up the matching item, and dispatches its `onSelect`.
  // Mirrored from a layout effect with no dep array — refreshed on every
  // commit, before any passive effect or user event can read it.
  const itemsRef = useRef(items)
  useLayoutEffect(() => {
    itemsRef.current = items
  })
  const listRef = useRef<HTMLDivElement | null>(null)
  const handleListClick = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null
    const button = target?.closest<HTMLElement>('[data-breadcrumb-overflow-item]')
    if (!button) return
    const key = button.dataset['breadcrumbOverflowItem']
    if (!key) return
    const item = itemsRef.current.find((it) => (it.testId ?? it.id) === key)
    item?.onSelect?.(event)
    setOpen(false)
  }, [])
  const getMenuItems = useCallback((): HTMLButtonElement[] => {
    const list = listRef.current
    if (!list) return []
    return Array.from(
      list.querySelectorAll<HTMLButtonElement>('button[data-breadcrumb-overflow-item]'),
    )
  }, [])
  // APG menu pattern: focus moves to the first menuitem when the menu
  // opens (Radix would otherwise focus the first tabbable inside the content).
  const handleOpenAutoFocus = useCallback(
    (event: Event) => {
      event.preventDefault()
      getMenuItems()[0]?.focus()
    },
    [getMenuItems],
  )
  // APG menu pattern: ArrowDown / ArrowUp rove focus across the
  // menuitems (wrapping); Home / End jump to the first / last. The toolbar's
  // ArrowLeft/ArrowRight handler can't reach these — the popover content is
  // portaled and it only queries `data-breadcrumb-crumb` anyway.
  const handleListKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      const buttons = getMenuItems()
      if (buttons.length === 0) return
      const current = buttons.indexOf(document.activeElement as HTMLButtonElement)
      let next: number
      switch (event.key) {
        case 'ArrowDown': {
          next = current < 0 ? 0 : (current + 1) % buttons.length
          break
        }
        case 'ArrowUp': {
          next = current < 0 ? buttons.length - 1 : (current - 1 + buttons.length) % buttons.length
          break
        }
        case 'Home': {
          next = 0
          break
        }
        case 'End': {
          next = buttons.length - 1
          break
        }
        default: {
          return
        }
      }
      event.preventDefault()
      // React portals bubble events through the REACT tree, not the DOM tree
      // — without this, Home/End would also reach the toolbar's roving-focus
      // handler and yank focus back out to a toolbar crumb.
      event.stopPropagation()
      buttons[next]?.focus()
    },
    [getMenuItems],
  )
  return (
    <div className="flex shrink-0 items-center" data-slot="breadcrumb-overflow">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            data-breadcrumb-crumb="overflow"
            aria-label={ariaLabel}
            aria-haspopup="menu"
            aria-expanded={open}
            className={overflowTriggerClass}
          >
            <MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="w-auto min-w-[180px] max-w-[320px] p-1"
          // Radix popover content is an implicit `role="dialog"` — it needs
          // an accessible name of its own (axe `aria-dialog-name`).
          aria-label={ariaLabel}
          onOpenAutoFocus={handleOpenAutoFocus}
        >
          <div
            ref={listRef}
            data-slot="breadcrumb-overflow-list"
            className="flex flex-col gap-0.5"
            role="menu"
            aria-label={ariaLabel}
            tabIndex={-1}
            onClick={handleListClick}
            onKeyDown={handleListKeyDown}
          >
            {items.map((item) => (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                tabIndex={-1}
                data-breadcrumb-overflow-item={item.testId ?? item.id}
                {...delegatedMiddleClickProps(() => item.onOpenInTab)}
                className={cn(menuRowVariants(), 'text-xs text-muted-foreground')}
              >
                <TruncatedText>{item.label}</TruncatedText>
              </button>
            ))}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  )
}

export function Breadcrumb({
  items,
  endsAtParent = false,
  ariaLabel,
  home,
  className,
  overflowAriaLabel,
}: BreadcrumbProps): React.ReactElement | null {
  const { t } = useTranslation()
  const toolbarRef = useRef<HTMLDivElement | null>(null)

  const focusIndex = useCallback((index: number) => {
    const root = toolbarRef.current
    if (!root) return
    const buttons = Array.from(
      root.querySelectorAll<HTMLButtonElement>('button[data-breadcrumb-crumb]'),
    )
    if (buttons.length === 0) return
    const clamped = Math.max(0, Math.min(buttons.length - 1, index))
    buttons[clamped]?.focus()
  }, [])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const root = toolbarRef.current
      if (!root) return
      // The overflow popover's content is portaled to `document.body`, but
      // React portals bubble events through the REACT tree — so keydowns on
      // the popover's menuitems reach this handler too. Without this guard,
      // any key the popover doesn't swallow (e.g. ArrowLeft/ArrowRight) would
      // yank focus out to a toolbar crumb and dismiss the menu.
      if (!root.contains(e.target as Node)) return
      const buttons = Array.from(
        root.querySelectorAll<HTMLButtonElement>('button[data-breadcrumb-crumb]'),
      )
      if (buttons.length === 0) return
      const active = document.activeElement as HTMLElement | null
      const currentIndex = active ? buttons.indexOf(active as HTMLButtonElement) : -1
      switch (e.key) {
        case 'ArrowRight': {
          e.preventDefault()
          const next = currentIndex < 0 ? 0 : Math.min(buttons.length - 1, currentIndex + 1)
          focusIndex(next)
          break
        }
        case 'ArrowLeft': {
          e.preventDefault()
          const prev = currentIndex < 0 ? 0 : Math.max(0, currentIndex - 1)
          focusIndex(prev)
          break
        }
        case 'Home': {
          e.preventDefault()
          focusIndex(0)
          break
        }
        case 'End': {
          e.preventDefault()
          focusIndex(buttons.length - 1)
          break
        }
        default: {
          break
        }
      }
    },
    [focusIndex],
  )

  if (items.length === 0 && !home) return null

  // Overflow strategy: when the trail is longer than the threshold, keep the
  // first crumb + the final two crumbs visible and collapse everything in
  // between behind a `…` popover. The final crumb is the user's anchor and
  // therefore always visible.
  const shouldCollapse = items.length > OVERFLOW_THRESHOLD
  const headItem = shouldCollapse ? items[0] : null
  const middleItems = shouldCollapse ? items.slice(1, -2) : []
  const tailItems = shouldCollapse ? items.slice(-2) : items
  const tailStartIndex = shouldCollapse ? items.length - tailItems.length : 0

  return (
    <nav aria-label={ariaLabel} data-slot="breadcrumb" className={cn('w-full', className)}>
      <div
        ref={toolbarRef}
        data-slot="breadcrumb-list"
        role="toolbar"
        aria-orientation="horizontal"
        aria-label={ariaLabel}
        tabIndex={-1}
        onKeyDown={handleKeyDown}
        className={cn(
          'flex min-h-6 items-center gap-1 px-2 py-1 text-xs text-muted-foreground',
          'coarse:min-h-(--touch-target) coarse:py-2',
        )}
      >
        {home ? (
          <BreadcrumbHome
            onClick={home.onClick}
            ariaLabel={home.ariaLabel}
            testId={home.testId}
            dataAttributes={home.dataAttributes}
            icon={home.icon}
          />
        ) : null}
        {shouldCollapse && headItem ? (
          <Fragment key={`head-${headItem.id}`}>
            {home ? <BreadcrumbSeparator /> : null}
            <BreadcrumbItem
              label={headItem.label}
              isActive={false}
              onSelect={headItem.onSelect}
              onOpenInTab={headItem.onOpenInTab}
              testId={headItem.testId ?? headItem.id}
              dataAttributes={headItem.dataAttributes}
            />
            <BreadcrumbSeparator />
            <OverflowPopover
              items={middleItems}
              ariaLabel={overflowAriaLabel ?? t('breadcrumb.showHidden')}
            />
          </Fragment>
        ) : null}
        {tailItems.map((item, i) => {
          const indexInFullList = tailStartIndex + i
          const isLast = indexInFullList === items.length - 1
          // Insert a separator before every tail item *except* the very first
          // visible item when there's no home and we haven't collapsed.
          const needsLeadingSep = shouldCollapse || home != null || i > 0
          return (
            <Fragment key={item.id}>
              {needsLeadingSep ? <BreadcrumbSeparator /> : null}
              <BreadcrumbItem
                label={item.label}
                isActive={isLast && !endsAtParent}
                onSelect={item.onSelect}
                onOpenInTab={item.onOpenInTab}
                testId={item.testId ?? item.id}
                dataAttributes={item.dataAttributes}
              />
            </Fragment>
          )
        })}
      </div>
    </nav>
  )
}
Breadcrumb.displayName = 'Breadcrumb'
