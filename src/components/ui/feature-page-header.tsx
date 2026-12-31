/**
 * FeaturePageHeader — shared title/breadcrumb/actions chrome for top-level
 * views (PEND / design-system-ux-review-2026-05-09.md Tier 1 item 5).
 *
 * Standardises the "feature page" landmark: every top-level view carries a
 * real `<header>` + `<h1>` in its content, with its actions on the title row,
 * so the title sits in the same place on every view and screen readers land
 * on it via heading navigation (S3). The desktop top bar shows no
 * label; the page editor's title is its own (`PageTitleEditor`).
 * `ViewHeader`-portaled views (PageBrowser, HistoryView, SearchPanel) render
 * it inside the portal with `md:mt-3`, which tops the outlet's padding up to
 * the scroller's so their title sits where an in-content one does, and `mb-4`,
 * the 16 px every title has under it; agenda mode
 * renders it inside its `ViewHeader`.
 *
 * Layout:
 *   ┌─────────────────────────────────────────────────────────────┐
 *   │ breadcrumb? (optional, full-width row)                      │
 *   ├─────────────────────────────────────────────────────────────┤
 *   │ <h1>title</h1>           actions?        kebab?             │
 *   │ subtitle?                                                   │
 *   └─────────────────────────────────────────────────────────────┘
 *
 * Slots:
 *  - `title`            (required) — rendered as `<h1>`. The view's
 *                       accessible page title. Truncates on overflow.
 *                       Screen-reader only below `md` and on a phone on its
 *                       side, where the header bar shows the view's name.
 *  - `titleLabel`       (optional) — the heading's accessible name, where the
 *                       visible title says less than a screen reader needs.
 *  - `subtitle`         (optional) — a muted line under the title, which
 *                       leaves the screen with it.
 *  - `large`            (optional) — the 30 px title of the journal's views,
 *                       which a phone on its side keeps.
 *  - `breadcrumb`       (optional) — full node, typically a `<nav>` with
 *                       aria-label. Sits above the title row.
 *  - `actions`          (optional) — right-aligned action buttons /
 *                       toolbar content. Renders before `kebab`.
 *  - `kebab`            (optional) — overflow menu trigger pinned to the
 *                       far right.
 *  - `className`        — merged onto the outer `<header>` for layout
 *                       overrides (margin, sticky positioning, …).
 *
 * Why a fresh primitive rather than extending `ViewHeader`?
 *  - `ViewHeader` is a *portal* wrapper that lifts content above the
 *    main `<ScrollArea>` so filter bars stick during scroll. Its
 *    children are freeform.
 *  - `FeaturePageHeader` is a *styled* primitive with a fixed slot
 *    contract. Views can compose the two (portal the styled header into
 *    the outlet) or render the styled header inline.
 *  - Folding the two into one component would either lose the portal
 *    behaviour or force every consumer to thread title/actions through
 *    the outlet layer.
 */

import type * as React from 'react'

import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { cn } from '@/lib/utils'

export interface FeaturePageHeaderProps {
  /** Page title rendered as `<h1>`. */
  title: React.ReactNode
  /** The `<h1>`'s accessible name, when it is not `title`'s text. */
  titleLabel?: string | undefined
  /** A muted line under the title. */
  subtitle?: React.ReactNode
  /** The journal's 30 px title in place of the 24 px one. */
  large?: boolean
  /**
   * Optional content rendered above the title row. Typically a
   * `<nav aria-label="…">` breadcrumb naming the active sub-view.
   */
  breadcrumb?: React.ReactNode
  /**
   * Optional right-aligned action group (buttons, toolbar items). The
   * `actions` slot stays left of the `kebab` slot when both are
   * provided.
   */
  actions?: React.ReactNode
  /**
   * Optional overflow / kebab menu trigger pinned to the far right.
   * Conceptually distinct from `actions` so the kebab can be styled /
   * positioned independently (e.g. mobile-only collapse).
   */
  kebab?: React.ReactNode
  /** Forwarded to the outer `<header>` for layout overrides. */
  className?: string
  /** Forwarded ref. */
  ref?: React.Ref<HTMLElement>
}

const FeaturePageHeader = ({
  ref,
  title,
  titleLabel,
  subtitle,
  large = false,
  breadcrumb,
  actions,
  kebab,
  className,
}: FeaturePageHeaderProps) => {
  const phoneLayout = usePhoneLayout()
  const inBar = phoneLayout && !large
  return (
    <header
      ref={ref}
      data-slot="feature-page-header"
      className={cn(
        'feature-page-header flex flex-col gap-2',
        // A title-only header has nothing left to show on a phone, so it leaves
        // the flow and its parent's `space-y-*` or `gap-*` puts no gap under it.
        breadcrumb == null &&
          actions == null &&
          kebab == null &&
          (inBar ? 'absolute' : 'max-md:absolute'),
        className,
      )}
    >
      {breadcrumb != null && <div data-slot="feature-page-header-breadcrumb">{breadcrumb}</div>}
      {/* A touch button is taller than a `large` title: every row takes that height,
        so the title stands the same with buttons beside it and without. */}
      <div className={cn('flex items-center gap-2', large && 'coarse:min-h-(--touch-target)')}>
        {/* On a phone the header bar already names the view (the shell label,
          or the journal's date and mode), so the visible title would be the
          second one on the screen. It stays the view's one heading for
          assistive tech. */}
        <h1
          data-slot="feature-page-header-title"
          aria-label={titleLabel}
          className={cn(
            'flex-1 truncate max-md:sr-only',
            // The padding holds a deeper descender than Inter's, which `truncate` would cut.
            large ? '-mb-1 pb-1 text-title' : 'text-2xl font-semibold tracking-tight',
            inBar && 'sr-only',
          )}
        >
          {title}
        </h1>
        {actions != null && (
          <div data-slot="feature-page-header-actions" className="ml-auto flex items-center gap-1">
            {actions}
          </div>
        )}
        {kebab != null && (
          <div data-slot="feature-page-header-kebab" className="flex items-center">
            {kebab}
          </div>
        )}
      </div>
      {subtitle != null && (
        <p
          data-slot="feature-page-header-subtitle"
          className={cn('-mt-1 text-sm text-muted-foreground max-md:sr-only', inBar && 'sr-only')}
        >
          {subtitle}
        </p>
      )}
    </header>
  )
}

FeaturePageHeader.displayName = 'FeaturePageHeader'

export { FeaturePageHeader }
