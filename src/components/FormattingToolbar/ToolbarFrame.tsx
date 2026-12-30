/**
 * The frame both editing toolbars share: the block editor's
 * (`FormattingToolbar`) and *Edit as Markdown*'s (`PageSourceToolbar`).
 * It lays out the items it is given, collapses the lowest-priority
 * ones into a `MoreHorizontal` overflow popover when the bar is too narrow
 * (`useToolbarOverflow`, measured on an off-screen sentinel; a bottom-sheet
 * list on a phone, as the block menu is), keeps one tab
 * stop with arrow-key roving, and on touch pins the bar to the bottom
 * of the screen, on top of the soft keyboard. What each item is, and what it does, is the
 * caller's `renderItem`.
 */

import type { Editor } from '@tiptap/react'
import { MoreHorizontal } from 'lucide-react'
import type React from 'react'
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { usePinToolbar } from '@/components/FormattingToolbar/pinned-toolbar'
import {
  type RenderMode,
  toolbarMenuClose,
  toolbarPressHandlers,
} from '@/components/FormattingToolbar/shared'
import { IconButton } from '@/components/ui/icon-button'
import { MenuPopoverContent } from '@/components/ui/menu-popover-content'
import { MenuSheet } from '@/components/ui/menu-sheet'
import { Popover, PopoverAnchor } from '@/components/ui/popover'
import { Separator } from '@/components/ui/separator'
import { isSuggestionPopupVisible } from '@/editor/use-block-keyboard'
import { useIsTouch } from '@/hooks/useIsTouch'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { useRovingTabindex } from '@/hooks/useRovingTabindex'
import {
  OVERFLOW_TRIGGER_WIDTH_PX,
  TOUCH_OVERFLOW_TRIGGER_WIDTH_PX,
  type ToolbarItem,
  useToolbarOverflow,
} from '@/hooks/useToolbarOverflow'
import { matchesShortcutBinding } from '@/lib/keyboard-config'
import { marksTextBar } from '@/lib/mark-above'
import { cn } from '@/lib/utils'

/** First in More: on a phone Undo is the row most wanted there. */
const FIRST_IN_MORE: ReadonlySet<string> = new Set(['toolbar.undo', 'toolbar.redo'])

export interface ToolbarFrameProps {
  /** The editor the bar acts on: More gives it the focus back. */
  editor: Editor
  items: ToolbarItem[]
  /** A button item, as `mode` shows it; `closeOverflow` closes the overflow popover it may be in. */
  renderItem: (
    item: ToolbarItem,
    mode: RenderMode,
    closeOverflow: () => void,
  ) => React.ReactElement | null
  label: string
  testId: string
  /** The editor the bar acts on, for `aria-controls`. */
  controls?: string | undefined
  /** Added to the inline (non-touch) bar's classes. */
  className?: string | undefined
}

export function ToolbarFrame({
  editor,
  items,
  renderItem,
  label,
  testId,
  controls,
  className,
}: ToolbarFrameProps): React.ReactElement {
  const { t } = useTranslation()
  // On coarse-pointer (touch) devices an inline toolbar scrolls away
  // with its editor and ends up hidden behind the soft keyboard. Pin the touch
  // instance to the bottom of the layout viewport, which on Android ends at the
  // keyboard's top (`MainActivity.kt`). Desktop keeps the inline layout.
  const isTouch = useIsTouch()
  usePinToolbar(isTouch)
  const phoneLayout = usePhoneLayout()
  const [overflowPopoverOpen, setOverflowPopoverOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const sentinelRef = useRef<HTMLDivElement>(null)
  const overflowMenuId = useId()
  useLayoutEffect(() => (isTouch ? undefined : marksTextBar(containerRef.current)), [isTouch])

  // WAI-ARIA toolbar roving-tabindex model: one tab stop, Arrow/Home/End
  // move focus between the visible buttons. The hook needs the container node;
  // compose its callback ref with `containerRef` (used for overflow
  // measurement) so both observe the same element. The off-screen measurement
  // sentinel renders duplicate buttons, but it carries `aria-hidden="true"` and
  // the hook ignores any button inside an `aria-hidden` / `inert` subtree, so
  // the sentinel's buttons never join the roving set or steal the tab stop.
  const roving = useRovingTabindex()
  const setContainer = (node: HTMLDivElement | null) => {
    containerRef.current = node
    roving.containerRef(node)
  }

  const { visible, overflowed } = useToolbarOverflow(
    containerRef,
    sentinelRef,
    items,
    isTouch ? TOUCH_OVERFLOW_TRIGGER_WIDTH_PX : OVERFLOW_TRIGGER_WIDTH_PX,
  )

  // Tab indents, so the bar has a key of its own; Escape goes back to the text. At the document:
  // the bubble over a selection is a bar apart, and it comes first.
  const steer = useEffectEvent((e: KeyboardEvent) => {
    const bubble = document.querySelector('.selection-bubble-menu')
    const target = e.target as Node
    if (editor.view.dom.contains(target)) {
      if (!matchesShortcutBinding(e, 'focusToolbar') || isSuggestionPopupVisible()) return
      const shown = bubble ?? containerRef.current
      shown?.querySelector<HTMLElement>('button[tabindex="0"]')?.focus()
    } else if (
      e.key === 'Escape' &&
      (containerRef.current?.contains(target) || bubble?.contains(target))
    ) {
      editor.commands.focus()
    } else return
    e.preventDefault()
    e.stopPropagation()
  })
  useEffect(() => {
    document.addEventListener('keydown', steer, true)
    return () => document.removeEventListener('keydown', steer, true)
  }, [])

  const closeOverflow = () => setOverflowPopoverOpen(false)

  const render = (item: ToolbarItem, mode: RenderMode): React.ReactElement | null => {
    if (item.kind !== 'separator') return renderItem(item, mode, closeOverflow)
    if (mode === 'overflow') return null
    return (
      <Separator
        key={item.key}
        orientation="vertical"
        className="border-l border-border/40 mx-0.5 h-4"
      />
    )
  }

  const moreButton = (
    <IconButton
      variant="ghost"
      size="icon-xs"
      tooltip={t('toolbar.moreTip')}
      ariaLabel={t('toolbar.more')}
      aria-haspopup="dialog"
      aria-expanded={overflowPopoverOpen}
      aria-controls={overflowMenuId}
      {...toolbarPressHandlers(() => setOverflowPopoverOpen((prev) => !prev))}
    >
      <MoreHorizontal />
    </IconButton>
  )
  const overflowMenuProps = {
    id: overflowMenuId,
    'data-editor-portal': '',
    'data-testid': 'toolbar-overflow-menu',
    ...toolbarMenuClose(editor, overflowPopoverOpen),
  }
  const overflowRows = (
    <div className="flex flex-col gap-0.5">
      {/*
       * Preserve group structure in the overflow popover.
       * `render` drops separator items in overflow mode, so the
       * list would otherwise be flat. Filter the separators out and
       * re-insert a divider whenever the group index changes,
       * mirroring the inline toolbar's inter-group dividers (and the
       * block context menu) on both desktop and touch.
       */}
      {overflowed
        .filter((item) => item.kind !== 'separator')
        .toSorted((a, b) => Number(FIRST_IN_MORE.has(b.key)) - Number(FIRST_IN_MORE.has(a.key)))
        .map((item, i, buttons) => {
          const prev = buttons[i - 1]
          const showDivider = prev != null && item.group !== prev.group
          return (
            <span key={`o-${item.key}`}>
              {showDivider && <Separator className="my-1" data-testid="overflow-group-divider" />}
              {render(item, 'overflow')}
            </span>
          )
        })}
    </div>
  )

  return (
    <div
      tabIndex={-1}
      ref={setContainer}
      onKeyDown={roving.onKeyDown}
      onFocus={roving.onFocus}
      role="toolbar"
      aria-label={label}
      aria-controls={controls}
      className={cn(
        'formatting-toolbar flex items-center gap-0.5 border-border/40 bg-muted/30 px-2 py-px',
        // Touch: pinned to the screen's foot, beside a pinned sidebar (`SidebarInset`); desktop:
        // inline, beside its editor.
        isTouch
          ? 'fixed right-0 bottom-0 left-(--sidebar-cover,0px) z-30 gap-1 overflow-x-auto border-t px-1.5 py-1.5 bg-muted'
          : // `rounded-t-md` matches the frame it heads (Edit as Markdown).
            cn('relative rounded-t-md border-b', className),
      )}
      data-testid={testId}
      data-pinned={isTouch ? 'true' : undefined}
      data-editor-portal=""
    >
      {visible.map((item) => (
        <span key={`v-${item.key}`} className="inline-flex">
          {render(item, 'inline')}
        </span>
      ))}

      {overflowed.length > 0 &&
        (phoneLayout ? (
          <>
            {moreButton}
            <MenuSheet
              open={overflowPopoverOpen}
              onOpenChange={setOverflowPopoverOpen}
              title={t('toolbar.more')}
              {...overflowMenuProps}
            >
              {overflowRows}
            </MenuSheet>
          </>
        ) : (
          <Popover open={overflowPopoverOpen} onOpenChange={setOverflowPopoverOpen}>
            <PopoverAnchor asChild>{moreButton}</PopoverAnchor>
            <MenuPopoverContent align="end" aria-label={t('toolbar.more')} {...overflowMenuProps}>
              {overflowRows}
            </MenuPopoverContent>
          </Popover>
        ))}

      {/*
       * Off-screen sentinel used by `useToolbarOverflow` to measure
       * each item's natural width. Mirrors every item (visible or
       * overflowed) so widths are always available, with
       * `aria-hidden="true"` so testing-library / a11y traversal
       * skip the duplicates.
       */}
      <div
        ref={sentinelRef}
        aria-hidden="true"
        data-testid="toolbar-sentinel"
        className="pointer-events-none absolute -left-[9999px] top-0 flex items-center gap-0.5"
        style={{ visibility: 'hidden' }}
      >
        {items.map((item) => (
          <span key={`s-${item.key}`} data-toolbar-item-key={item.key} className="inline-flex">
            {item.kind === 'separator' ? (
              <span className="border-l border-border/40 mx-0.5 h-4" />
            ) : (
              renderItem(item, 'sentinel', closeOverflow)
            )}
          </span>
        ))}
      </div>
    </div>
  )
}
