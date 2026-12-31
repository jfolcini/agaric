/**
 * BlockGutterControls — drag handle (+ multi-select checkbox) in the narrow
 * left gutter of each sortable block.
 *
 * Extracted from SortableBlock to reduce duplication.
 *
 * Low-frequency actions such as History and Delete live in the right-click /
 * long-press context menu, not here. The gutter keeps only the two controls that must be
 * reachable directly on the row: the drag handle (reorder) and — while a
 * multi-selection is active — the select checkbox.
 *
 * The drag handle is rendered via the `GutterButton` helper which wraps a
 * `<button>` inside `Tooltip` / `TooltipTrigger` / `TooltipContent`.
 */

import type { DraggableAttributes, DraggableSyntheticListeners } from '@dnd-kit/core'
import type { LucideIcon } from 'lucide-react'
import { GripVertical } from 'lucide-react'
import React from 'react'
import { Trans, useTranslation } from 'react-i18next'

import { BlockMenuRequest } from '@/components/block-tree/block-menu-request'
import { ShortcutHint } from '@/components/common/ShortcutHint'
import { Checkbox } from '@/components/ui/checkbox'
import { Kbd } from '@/components/ui/kbd'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useIsTouch } from '@/hooks/useIsTouch'
import { shownText } from '@/hooks/useUndoShortcuts'
import { getShortcutKeys, toAriaKeyshortcuts } from '@/lib/keyboard-config'
import { capturePreDragFocus } from '@/lib/pre-drag-focus'
import { cn } from '@/lib/utils'
import { selectIsPicking, useBlockStore } from '@/stores/blocks'
import { useResolveStore } from '@/stores/resolve'

/**
 * Gutter radius scale — the proportional scale is intentional and
 * best-in-class; do NOT bump small controls to `rounded-md` (it makes tiny
 * icon buttons blobby):
 *   - `rounded-sm` → icon buttons (drag handle)
 *   - `rounded-md` → touch grip
 * The icon-button radius lives in `GUTTER_BUTTON_BASE` so it can't silently
 * diverge.
 */

/** A gutter button's look without its reveal: page mode's grip, shown only on the block it is placed on. */
export const GUTTER_BUTTON_LOOK =
  'flex-shrink-0 p-0.5 rounded-sm text-muted-foreground focus-ring-visible active:scale-95 touch-target'

/** Shared visibility / interaction classes for every gutter button. */
export const GUTTER_BUTTON_BASE = `${GUTTER_BUTTON_LOOK} opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto [.block-active_&]:opacity-100 [.block-active_&]:pointer-events-auto focus-visible:opacity-100 focus-visible:pointer-events-auto transition-opacity`

/* ── GutterButton ───────────────────────────────────────────────── */

interface GutterButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  icon: LucideIcon
  /** Text shown inside the tooltip. */
  label: string
  /** The shortcuts whose keys follow the label. */
  shortcutIds?: readonly string[]
  ariaLabel: string
  testId?: string
  ref?: React.Ref<HTMLButtonElement>
}

/**
 * A single gutter button wrapped in a Radix Tooltip.
 *
 * Extra props (dnd-kit `attributes`/`listeners`, `onPointerDown`, etc.)
 * are forwarded to the underlying `<button>`.
 */
export const GutterButton = ({
  ref,
  icon: Icon,
  label,
  shortcutIds,
  ariaLabel,
  testId,
  className,
  ...buttonProps
}: GutterButtonProps) => (
  // No `openOnLongPress`: a grip held before it is dragged would keep its tooltip through the drag.
  <Tooltip>
    <TooltipTrigger asChild>
      <button
        ref={ref}
        type="button"
        className={cn(GUTTER_BUTTON_BASE, className)}
        aria-label={ariaLabel}
        data-testid={testId}
        {...buttonProps}
      >
        <Icon className="size-[1em]" />
      </button>
    </TooltipTrigger>
    <TooltipContent side="left" sideOffset={4}>
      {label}
      {shortcutIds && <ShortcutHint ids={shortcutIds} />}
    </TooltipContent>
  </Tooltip>
)
GutterButton.displayName = 'GutterButton'

export const MOVE_BLOCK_SHORTCUTS = ['moveBlockUp', 'moveBlockDown']

/* ── BlockGutterControls ────────────────────────────────────────── */

interface BlockGutterControlsProps {
  blockId: string
  /** The block's text: its first line tells its handle from the others. */
  content?: string | undefined
  /** dnd-kit sortable `attributes` — spread onto the drag handle button. */
  dragAttributes?: DraggableAttributes
  /** dnd-kit sortable `listeners` — spread onto the drag handle button. */
  dragListeners?: DraggableSyntheticListeners
  /** Whether this block is part of the active multi-selection (B1, #217). */
  isSelected?: boolean | undefined
  /** Toggle this block's membership in the multi-selection (B1, #217). */
  onSelect?: ((blockId: string, mode: 'toggle' | 'range') => void) | undefined
}

export const BlockGutterControls = React.memo(
  ({
    blockId,
    content = '',
    dragAttributes,
    dragListeners,
    isSelected,
    onSelect,
  }: BlockGutterControlsProps): React.ReactElement => {
    const { t } = useTranslation()
    const isTouch = useIsTouch()
    // An ordinary line whole, so that two which start alike are told apart.
    const handleText = useResolveStore(() => shownText(content, 100))
    // Whether a multi-selection is currently in progress anywhere. Multi-select
    // is a rarely-used feature, so the checkbox shouldn't add chrome to the
    // common hover state — it only earns a place once you're actually selecting.
    const hasSelection = useBlockStore((s) =>
      isTouch ? selectIsPicking(s) : s.selectedBlockIds.length > 0,
    )
    const picking = useBlockStore((s) => isSelected && selectIsPicking(s))

    // Snapshot the focus for restore-on-cancel before this press
    // blurs the editor (`pre-drag-focus.ts` says when it is used). We compose
    // with dnd-kit's own `pointerdown` listener so the drag still activates.
    // `getState()` (not a reactive subscription) reads the value at press time
    // without re-rendering the gutter on every focus change.
    const handleDragHandlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
      capturePreDragFocus(useBlockStore.getState().focusedBlockId)
      dragListeners?.['onPointerDown']?.(e)
    }

    // Multi-select checkbox visibility: the checkbox
    // must NEVER reserve gutter space — multi-select is seldom used and the space
    // is precious. On a fine pointer it takes the grip's cell and the grip hangs left of
    // it, out of flow, so a selection moves no text (a lane holding both
    // outgrows its width) and the grip stays outermost. It is NOT in
    // the DOM at all unless:
    //   - this block is selected → forced visible, doubling as selection feedback;
    //   - a multi-selection is already active → on the other rows too, to extend
    //     it: hover-revealed, and on touch, which has no hover, always shown.
    // With no active selection it is omitted entirely (a selection starts with
    // Ctrl/Cmd+Click, on touch with the block menu's *Select*).
    const selectCheckbox =
      onSelect && (isSelected || hasSelection) ? (
        <Tooltip>
          <TooltipTrigger asChild>
            {/* The tooltip sits on a wrapper: on the Checkbox it would replace
                the `data-state` the checked styles key on. */}
            <span className="inline-flex flex-shrink-0">
              <Checkbox
                checked={isSelected ?? false}
                onCheckedChange={() => onSelect(blockId, 'toggle')}
                // The gutter row also handles clicks (long-press, focus); keep the
                // checkbox's own click from bubbling into block focus/selection.
                onClick={(e) => e.stopPropagation()}
                onPointerDown={(e) => e.stopPropagation()}
                className={cn(
                  'transition-opacity',
                  isSelected || isTouch
                    ? // Selected → always visible (selection feedback).
                      // The one block that Escape left selected has the cursor's ring for it
                      // while that is drawn: a task would show two boxes side by side.
                      cn('opacity-100', !picking && 'key-led:group-focus/row:opacity-0')
                    : // A selection is active → hover-reveal so you can extend it.
                      'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100',
                )}
                aria-label={t('block.selectBlock')}
                data-testid="block-select-checkbox"
                tabIndex={-1}
              />
            </span>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            <Trans
              i18nKey="block.selectTip"
              components={{
                toggle: <Kbd keys="Ctrl + Click" />,
                range: <Kbd keys="Shift + Click" />,
              }}
            />
          </TooltipContent>
        </Tooltip>
      ) : null

    const dragHandle = (
      <GutterButton
        icon={GripVertical}
        label={t('block.reorderTip')}
        shortcutIds={MOVE_BLOCK_SHORTCUTS}
        ariaLabel={`${t('block.reorder')} ${handleText}`.trim()}
        testId="drag-handle"
        // The drag handle must follow the same per-block hover contract as
        // every other gutter control — hidden at rest (`opacity-0` from
        // GUTTER_BUTTON_BASE) and revealed only on `group-hover` /
        // `group-focus-within` / `.block-active`.
        // The drag handle stays text-only on hover (no `hover:bg-accent`)
        // — the grip reads as ambient chrome better without a hover plate.
        className={cn(
          'drag-handle cursor-grab hover:text-foreground',
          // `drag-handle-beside`: the line in that cell breaks around it (`.indent-guide`).
          selectCheckbox &&
            'drag-handle-beside absolute right-full top-1/2 -translate-y-1/2 mr-[calc(var(--block-inset)-0.125rem)]',
        )}
        // B: expose the keyboard-reorder shortcut to assistive tech.
        aria-keyshortcuts={toAriaKeyshortcuts(
          MOVE_BLOCK_SHORTCUTS.map(getShortcutKeys).join(' / '),
        )}
        // Where the focus goes when a link's popover closes (`EditableBlock`).
        // The drag handle is the only gutter button guaranteed to render on every block.
        data-context-trigger="true"
        {...dragAttributes}
        {...dragListeners}
        // Capture pre-drag focus before the press blurs the editor. Must
        // come AFTER `{...dragListeners}` so it wins the `onPointerDown` slot;
        // it re-invokes dnd-kit's own listener so the drag still activates.
        onPointerDown={handleDragHandlePointerDown}
        // Enter and Space pick the block up instead.
        onClick={(e) => {
          if (e.detail === 0) return
          const { left, bottom } = e.currentTarget.getBoundingClientRect()
          e.currentTarget.dispatchEvent(
            new BlockMenuRequest(false, { clientX: left, clientY: bottom }),
          )
        }}
      />
    )

    // ── Touch render — checkbox only ────────────────────────────────
    // The row itself is the touch drag activator (hold, then move — see
    // `SortableBlock`), so on touch this renders ONLY the selection checkbox,
    // and only while a multi-selection is active.
    if (isTouch) {
      return selectCheckbox ? (
        // From the text box's start, with the 20 px box centred where a task's would be.
        <div className="touch-select-slot flex h-block-line w-(--touch-target) flex-shrink-0 items-center pl-[calc(var(--block-inset)+var(--block-mark-center)-0.625rem)]">
          {selectCheckbox}
        </div>
      ) : (
        <></>
      )
    }

    // ── Desktop render — drag handle + checkbox (only while selecting) ──
    // `selectCheckbox` is null unless a selection is active or this block is
    // selected, so at rest the gutter shows only the hover-revealed drag handle.
    // The handle survives selection mode so a multi-selection can still be
    // dragged to a new place.
    return (
      <>
        {dragHandle}
        {selectCheckbox}
      </>
    )
  },
)
BlockGutterControls.displayName = 'BlockGutterControls'
