/**
 * BatchActionToolbar — shared wrapper for batch-action toolbars.
 *
 * A `SelectionBar` with a selection count badge, the caller's action buttons and, last, the ✕
 * that ends the selection, as the bar for blocks has.
 *
 * Used by Pages, Trash and History.
 */

import { X } from 'lucide-react'
import type React from 'react'
import { type RefObject, useEffect, useLayoutEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { SelectionBar } from '@/components/common/SelectionBar'
import { Badge } from '@/components/ui/badge'
import { IconButton } from '@/components/ui/icon-button'
import { BACK_PRIORITY_ZOOM, registerBackHandler } from '@/lib/back-chain'

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface BatchActionToolbarProps {
  selectedCount: number
  /** The list whose selection this acts on; focus returns to it (see below). */
  listRef: RefObject<HTMLElement | null>
  /** Ends the selection: the ✕, and Android's Back before it leaves the view. */
  onClear: () => void
  children: React.ReactNode
  className?: string
}

/** Focus the list, or its cursor row where that is its Tab stop, without scrolling it. */
export function focusListTabStop(list: HTMLElement | null): void {
  const tabStop = list?.tabIndex === 0 ? list : list?.querySelector<HTMLElement>('[tabindex="0"]')
  tabStop?.focus({ preventScroll: true })
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function BatchActionToolbar({
  selectedCount,
  listRef,
  onClear,
  children,
  className,
}: BatchActionToolbarProps): React.ReactElement {
  const { t } = useTranslation()
  const toolbarRef = useRef<HTMLDivElement>(null)
  // The toolbar unmounts when the selection empties. When one of its own
  // buttons emptied it, focus would fall to <body> with the toolbar; it goes to
  // the list's Tab stop instead (the list, or its cursor row), so the next key
  // still reaches the list. A layout cleanup runs before the node is removed.
  useLayoutEffect(() => {
    const toolbar = toolbarRef.current
    return () => {
      // Read at unmount, not at mount: the list renders after the toolbar, so
      // its ref is still empty when this effect runs.
      // oxlint-disable-next-line react-hooks/exhaustive-deps -- read at cleanup on purpose: the list mounts after this effect runs, so its ref is empty then
      const list = listRef.current
      if (toolbar?.contains(document.activeElement)) focusListTabStop(list)
    }
  }, [listRef])
  useEffect(
    () =>
      registerBackHandler(() => {
        onClear()
        return true
      }, BACK_PRIORITY_ZOOM),
    [onClear],
  )
  return (
    <SelectionBar
      ref={toolbarRef}
      role="toolbar"
      aria-label={t('batch.selectedCount', { count: selectedCount })}
      className={className}
    >
      <Badge tone="secondary">{t('batch.selectedCount', { count: selectedCount })}</Badge>
      {children}
      <IconButton
        variant="ghost"
        size="icon-xs"
        className="ml-auto"
        tooltip={t('history.clearSelectionButton')}
        ariaLabel={t('history.clearSelectionButton')}
        onClick={onClear}
      >
        <X />
      </IconButton>
    </SelectionBar>
  )
}
