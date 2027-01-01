/**
 * SortableBlock — drag-and-drop wrapper for blocks using @dnd-kit (p2-t9).
 *
 * Wraps EditableBlock with sortable behavior. A row's first glyph, its task
 * checkbox or its text, starts the column's edge, and what leads it hangs left
 * of that edge (`--block-hang`, `index.css`). Layout:
 * - Each of what leads the text takes one cell of the block grid
 *   (`--block-cell`, `layout.css`), and none is left empty between them.
 * - Desktop: the grip (hover-gated; the multi-select checkbox while a
 *   selection is active), then a parent's collapse chevron, then the edge.
 * - Touch: no grip. A tablet's chevron stands before the edge; a phone's ends
 *   the row, as the margin left of a top-level block's text cannot hold a
 *   44 px target. The row itself takes the one touch
 *   gesture: hold, then drag to move or release to open the menu.
 * - Below-block metadata row: priority badge, due / scheduled chips, repeat
 *   indicator, property chips and the attachment badge, left-aligned under the
 *   text and always visible.
 * - A faint indent guide per nesting level, down from the centre of the first
 *   box of the block it hangs from.
 * - One frame around all of it, which draws the editing box: it starts at the
 *   first of them, and holds no empty cell.
 *
 *   Desktop, parent: ( [grip] [chevron] | [checkbox?] [content]           )
 *   Desktop, leaf:            ( [grip]  | [checkbox?] [content]           )
 *   Tablet, parent:         ( [chevron] | [checkbox?] [content]           )
 *   Phone, parent:                    ( | [checkbox?] [content] [chevron] )
 *
 * History, Delete, Zoom and the indent/dedent + move ops live in the
 * right-click / long-press context menu (touch-friendly), not the gutter.
 */

import type { DraggableAttributes, DraggableSyntheticListeners } from '@dnd-kit/core'
import { useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { IndentDecrease, IndentIncrease, Trash2 } from 'lucide-react'
import React, { use, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { AttachmentList } from '@/components/attachments/AttachmentList'
import { BlockMenuRequest } from '@/components/block-tree/block-menu-request'
import { useBlockActions } from '@/components/block-tree/use-block-actions'
import { useBlockContextMenu } from '@/components/block-tree/use-block-context-menu'
import { type BlockResolvers, useBlockResolvers } from '@/components/block-tree/use-block-resolvers'
import { useBlockSwipeActions } from '@/components/block-tree/use-block-swipe-actions'
import { useBlockTouchLongPress } from '@/components/block-tree/use-block-touch-long-press'
import { BlockContextMenu } from '@/components/editor/BlockContextMenu'
import { BlockGutterControls } from '@/components/editor/BlockGutterControls'
import {
  BlockCollapseControl,
  BlockInlineControls,
  BlockMetadataRow,
  getInlinePropertyLimit,
} from '@/components/editor/BlockInlineControls'
import {
  BlockPropertyEditor,
  type BlockPropertyEditorProps,
} from '@/components/editor/BlockPropertyEditor'
import { attachToBlock, EditableBlock } from '@/components/editor/EditableBlock'
import { RestingDayContext } from '@/components/editor/resting-day'
import { UnsavedMark } from '@/components/editor/UnsavedMark'
import { useFileDrop } from '@/components/editor/useFileDrop'
import { textPointAtClick } from '@/editor/click-caret'
import { takesEmoji } from '@/editor/insert-emoji'
import { linkAtCaret } from '@/editor/revealed-markers'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import { offerUndo, takeBack } from '@/hooks/undo-message'
import { useBatchAttachments } from '@/hooks/useBatchAttachments'
import { useBlockRefCount } from '@/hooks/useBlockRefCounts'
import { isOnBlockRefChip } from '@/hooks/useBlockRefPeek'
import type { InlineProperty } from '@/hooks/useExtraBlockProperties'
import { useIsMobile } from '@/hooks/useIsMobile'
import { useIsTouch } from '@/hooks/useIsTouch'
import { useBlockTagChips } from '@/hooks/usePageBlockTags'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { usePropertyDefForEdit } from '@/hooks/usePropertyDefForEdit'
import { useIsBlockBeingRead } from '@/hooks/useReadAloud'
import { shownText } from '@/hooks/useUndoShortcuts'
import { detectBlockType } from '@/lib/block-type-convert'
import { isInternalPropertyKey } from '@/lib/block-utils'
import { FILE_DROP_RING } from '@/lib/file-drag'
import type { PriorityStep } from '@/lib/priority-levels'
import { isClosedTaskState, type TodoState } from '@/lib/task-states'
import { isInsideEditableText, takesSidewaysDrag } from '@/lib/touch-press'
import { cn } from '@/lib/utils'
import { selectIsPicking, useBlockStore } from '@/stores/blocks'
import { getPageStore, usePageBlockStoreOptional } from '@/stores/page-blocks'

/** Pixels of left padding per depth level. */
export const INDENT_WIDTH = 24

/**
 * The mobile swipe-gesture affordances (delete backdrop, indent/outdent
 * accents). Extracted to a pure module-level component so the conditional backdrops don't inflate
 * `SortableBlockInner`'s cyclomatic complexity. Each backdrop renders only when
 * its gesture is the active `gestureIntent`, exactly as before. All branches
 * are already gated on `isTouchDevice` by the caller, so this renders nothing
 * on fine pointers.
 */
function SwipeAffordances({
  blockId,
  onDelete,
  onIndent,
  onDedent,
  gestureIntent,
  thresholdCrossed,
  onReset,
}: {
  blockId: string
  onDelete?: ((blockId: string) => void) | undefined
  onIndent?: ((blockId: string) => void | Promise<void>) | undefined
  onDedent?: ((blockId: string) => void | Promise<void>) | undefined
  gestureIntent: string | null | undefined
  thresholdCrossed: boolean
  onReset: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <>
      {/* ── Swipe-to-delete backdrop (mobile only) ──────────────── */}
      {/* progressive cue — the backdrop is a muted destructive
            tint while the gesture only reveals the action, then flips to
            the solid destructive variant + t('block.swipe.releaseToDelete') label
            once the auto-delete threshold is crossed mid-drag.
            #1732: gate on the hook's gestureIntent === 'delete' rather than
            "any left translate", so a left swipe that's actually an outdent no
            longer flashes the destructive delete backdrop before outdenting. */}
      {onDelete && gestureIntent === 'delete' && (
        <div
          className={cn(
            'absolute right-0 top-0 bottom-0 flex items-center justify-center gap-2 px-3',
            'transition-colors duration-normal',
            thresholdCrossed
              ? 'bg-destructive text-destructive-foreground'
              : 'bg-destructive/10 text-destructive',
          )}
          style={{ width: thresholdCrossed ? '100%' : 80 }}
          data-swipe-delete=""
          data-testid="swipe-delete-action"
          data-threshold-crossed={thresholdCrossed ? 'true' : 'false'}
        >
          <button
            type="button"
            aria-label={t('block.delete')}
            className="flex items-center justify-center h-full focus-ring-visible focus-visible:-outline-offset-3"
            onClick={() => {
              onDelete(blockId)
              onReset()
            }}
          >
            {/* Larger icon for swipe gesture affordance */}
            <Trash2 className="h-5 w-5" />
          </button>
          {thresholdCrossed && (
            <span
              className="hidden text-sm font-medium coarse:inline"
              data-testid="swipe-release-hint"
            >
              {t('block.swipe.releaseToDelete')}
            </span>
          )}
        </div>
      )}
      {/* ── Swipe-to-indent affordance (mobile only) ────────────── */}
      {/* #1748: a right swipe past the indent threshold previously slid the row
            over a blank gutter with no cue. Mirror the delete backdrop with a
            non-destructive accent one on the LEFT edge (the side the content
            slides away from) so the indent gesture is discoverable/confirmed. */}
      {onIndent && gestureIntent === 'indent' && (
        <div
          className={cn(
            'absolute left-0 top-0 bottom-0 flex items-center justify-center gap-2 px-3',
            'transition-colors duration-normal',
            'bg-ring/10 text-ring',
          )}
          style={{ width: 80 }}
          data-testid="swipe-indent-action"
        >
          <IndentIncrease className="h-5 w-5" />
          <span
            className="hidden text-sm font-medium coarse:inline"
            data-testid="swipe-indent-hint"
          >
            {t('block.swipe.indentHint')}
          </span>
        </div>
      )}
      {/* ── Swipe-to-outdent affordance (mobile only) ───────────── */}
      {/* #1732: a short left swipe in the outdent band is non-destructive, so it
            gets the same neutral accent backdrop as indent (on the RIGHT edge,
            mirroring the delete side) instead of the red delete cue. */}
      {onDedent && gestureIntent === 'outdent' && (
        <div
          className={cn(
            'absolute right-0 top-0 bottom-0 flex items-center justify-center gap-2 px-3',
            'transition-colors duration-normal',
            'bg-ring/10 text-ring',
          )}
          style={{ width: 80 }}
          data-testid="swipe-outdent-action"
        >
          <IndentDecrease className="h-5 w-5" />
          <span
            className="hidden text-sm font-medium coarse:inline"
            data-testid="swipe-outdent-hint"
          >
            {t('block.swipe.outdentHint')}
          </span>
        </div>
      )}
    </>
  )
}

/** Resolver callbacks forwarded to the editor body. */
interface ResolverProps {
  resolveBlockTitle?: ((id: string) => string) | undefined
  resolveTagName?: ((id: string) => string) | undefined
  resolveBlockStatus?: ((id: string) => 'active' | 'deleted') | undefined
  resolveTagStatus?: ((id: string) => 'active' | 'deleted') | undefined
}

/** Property-editor state forwarded straight through to `BlockPropertyEditor`. */
type PropertyEditorProps = Pick<
  BlockPropertyEditorProps,
  | 'editingProp'
  | 'setEditingProp'
  | 'editingKey'
  | 'setEditingKey'
  | 'selectOptions'
  | 'isRefProp'
  | 'refPages'
  | 'refSearch'
  | 'setRefSearch'
  | 'valueType'
>

/**
 * One faint line per level above the row, down from the centre of that ancestor's first box: its
 * checkbox, bullet or number, or under its first letter. A level is a cell wide, so each passes
 * through the centre of a cell of this row (`.indent-guide`, which leaves it out where a glyph or
 * the row's frame shows). `frameCells`: how many cells left of its edge that frame spans.
 */
function IndentGuides({ depth, frameCells }: { depth: number; frameCells: number }) {
  return Array.from({ length: depth }, (_, level) => {
    const cell = depth - level
    return (
      <span
        key={level}
        aria-hidden="true"
        data-testid="indent-guide"
        data-cell={cell}
        data-frame={cell <= frameCells ? 'in' : cell === frameCells + 1 ? 'beside' : undefined}
        className="indent-guide"
        style={{
          left: `calc(var(--block-hang) + var(--indent-width) * ${level} + var(--block-mark-center) - 0.5px)`,
        }}
      />
    )
  })
}

interface SortableBlockBodyProps extends ResolverProps, PropertyEditorProps {
  blockId: string
  content: string
  isFocused: boolean
  isTouchDevice: boolean
  /** A parent's chevron stands before its text; on a phone it ends the row (`BlockCollapseControl`'s `atRowEnd`). */
  chevronBeside: boolean
  frameCells: number
  swipeTranslateX: number
  /** Its menu is open: the row keeps the hover's tint while the pointer is on the menu. */
  menuOpen: boolean
  hasChildren: boolean
  isCollapsed: boolean
  todoState?: (string | null) | undefined
  priority?: (string | null) | undefined
  dueDate?: (string | null) | undefined
  scheduledDate?: (string | null) | undefined
  properties?: InlineProperty[] | undefined
  filteredProperties: InlineProperty[]
  maxInlineProperties: number
  isSelected?: boolean | undefined
  attachmentCount: number
  /** How many blocks reference this one (#6746). */
  refCount: number
  /** Zooms the block, where its references list. */
  onZoomIn?: ((blockId: string) => void) | undefined
  showAttachments: boolean
  rovingEditor: RovingEditorHandle
  attributes: DraggableAttributes
  listeners: DraggableSyntheticListeners
  onSelect?: ((blockId: string, mode: 'toggle' | 'range') => void) | undefined
  onToggleCollapse?: ((blockId: string) => void) | undefined
  onSetTodo?: ((blockId: string, state: TodoState) => void | Promise<void>) | undefined
  onOpenDatePicker?:
    | ((blockId: string, mode: 'due' | 'schedule', anchor?: HTMLElement) => void)
    | undefined
  onTogglePriority?: ((blockId: string, next?: PriorityStep) => void | Promise<void>) | undefined
  onShowProperties?: ((blockId: string, key?: string) => void) | undefined
  onNavigate?: ((id: string) => void) | undefined
  onToggleAttachments: () => void
  onEditProp: (prop: { key: string; value: string }) => void
  onEditKey: (keyInfo: { oldKey: string; value: string }) => void
}

/**
 * Where a row's frame starts and its text lands (`--block-hang` in all): just left of the outermost
 * cell the row fills, so no frame holds an empty one. With a mouse that cell is the grip's, before
 * a parent's chevron or beside a leaf's text; with a finger, which has no grip, the chevron's on a
 * tablet. Any other row's starts at the text box.
 */
function frameEdgeClass(isTouch: boolean, frameCells: number): string {
  if (!isTouch) return cn('pl-(--block-frame-pad)', frameCells === 1 && 'ml-(--block-cell)')
  return frameCells === 1
    ? 'pl-[calc(var(--block-hang)-var(--block-inset))]'
    : 'ml-[calc(var(--block-hang)-var(--block-inset))]'
}

/**
 * The sliding content wrapper: narrow gutter + inline controls +
 * property editor + editor body + collapsible attachment list. Extracted to a
 * pure subcomponent so its branchy presentational logic (slide transform,
 * gutter collapse, line-through-on-done, attachment list) lives outside
 * `SortableBlockInner` and stops inflating its cyclomatic complexity. Behaviour
 * is identical to the previous inline markup.
 */
function SortableBlockBody(props: SortableBlockBodyProps): React.ReactElement {
  const pageRestingDay = use(RestingDayContext)
  const tagIds = useBlockTagChips(props.blockId, props.content)
  const {
    blockId,
    content,
    isFocused,
    isTouchDevice,
    chevronBeside,
    frameCells,
    swipeTranslateX,
    menuOpen,
    hasChildren,
    isCollapsed,
    todoState,
    priority,
    dueDate,
    scheduledDate,
    properties,
    filteredProperties,
    maxInlineProperties,
    isSelected,
    attachmentCount,
    refCount,
    onZoomIn,
    showAttachments,
    rovingEditor,
    attributes,
    listeners,
    onSelect,
    onToggleCollapse,
    onSetTodo,
    onOpenDatePicker,
    onTogglePriority,
    onShowProperties,
    onNavigate,
    onToggleAttachments,
    onEditProp,
    onEditKey,
    resolveBlockTitle,
    resolveTagName,
    resolveBlockStatus,
    resolveTagStatus,
    editingProp,
    setEditingProp,
    editingKey,
    setEditingKey,
    selectOptions,
    isRefProp,
    refPages,
    refSearch,
    setRefSearch,
    valueType,
  } = props
  // Tab reaches a row that is not being edited: it needs the chip to change its date.
  const [keyboardInside, setKeyboardInside] = useState(false)
  const restingDay = isFocused || keyboardInside ? null : pageRestingDay

  const isSliding = isTouchDevice && swipeTranslateX !== 0
  const isClosedTask = isClosedTaskState(todoState)
  const textId = useId()
  const { t } = useTranslation()
  const pageId = usePageBlockStoreOptional((s) => s.rootParentId)
  const { isDragOver, fileDrop } = useFileDrop((files) =>
    attachToBlock(files, pageId, blockId, rovingEditor, t),
  )

  // The frame lights up as one row, so its empty places are its text's: a press beside the chips
  // is one on the text next to it, or leaves the caret where it is while the block is edited.
  const pressedControl = useRef(false)
  const pressEmptyPlace = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as Element
    const text = document.getElementById(textId)
    if (e.button !== 0 || text === null) return
    const onText = text.contains(target)
    const onEmptyPlace = !onText && (target.contains(text) || target.matches('.block-metadata-row'))
    if (e.type === 'mousedown') pressedControl.current = !onText && !onEmptyPlace
    // Let go beside the control it was pressed on, a press makes its click on the frame.
    if (!onEmptyPlace || pressedControl.current) return
    e.stopPropagation()
    if (isFocused || !text.dispatchEvent(new MouseEvent(e.type, e.nativeEvent))) e.preventDefault()
  }

  return (
    <div
      className={cn(
        // `items-start` + the controls' `min-h-block-line` (the first text
        // line box) keep the leading controls on the FIRST text line.
        'relative flex items-start gap-1 w-full max-sm:flex-wrap max-sm:gap-y-1.5 min-w-0',
        // Token-driven transition (respects prefers-reduced-motion).
        isSliding && 'swipe-content-sliding',
      )}
      data-testid="swipe-content"
      {...fileDrop}
      onFocus={(e) => {
        if (pageRestingDay && e.target.matches(':focus-visible')) setKeyboardInside(true)
      }}
      onBlur={(e) => {
        // The date picker gives the focus back to the chip that opened it.
        const stays = e.relatedTarget?.closest('[data-editor-portal]')
        if (!stays && !e.currentTarget.contains(e.relatedTarget)) setKeyboardInside(false)
      }}
      style={{
        transform: isSliding ? `translateX(${swipeTranslateX}px)` : undefined,
      }}
    >
      {/* The row's frame: everything the block shows, the grip and the chevron
            that hang left of its text included, so the editing box holds them
            and no empty cell (`frameEdgeClass`). It
            draws the editing box while the block is edited and the cursor
            row's ring; a selected block shows only its checked selection
            checkbox. The ring shows on `:focus` once a key was pressed
            (`key-led`, `src/lib/input-modality.ts`), never after a Ctrl+Click
            or on a touch device without a keyboard; not `:focus-visible`:
            Chromium does not count a Ctrl chord as keyboard use, so after a
            click into a block, Ctrl+Space and Ctrl+Arrow would move an
            unmarked cursor. Both inset: on a phone the frame starts at the
            column's edge, which cuts off a ring drawn outside it. */}
      {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- the frame only hands a press on its empty places to the text, which has the keys */}
      <div
        className={cn(
          'block-frame relative flex flex-1 min-w-0 items-start rounded-md transition-colors ring-inset key-led:group-focus/row:ring-[3px] key-led:group-focus/row:ring-ring',
          // The hover mark is the editing box's shape, the grip and the chevron inside it.
          isFocused ? 'block-editing' : menuOpen ? 'bg-accent/50' : 'hover:bg-accent/50',
          frameEdgeClass(isTouchDevice, frameCells),
          isDragOver && FILE_DROP_RING,
        )}
        data-testid="block-frame"
        data-menu-open={menuOpen || undefined}
        onMouseDown={pressEmptyPlace}
        onClick={pressEmptyPlace}
      >
        {/* ── Leading control lane (desktop) — drag handle ── */}
        {/* A parent's chevron stands in the cell after it. Touch
            reserves nothing: the row is the drag activator, so only the
            multi-select checkbox renders here, and only while a selection is
            active. */}
        {isTouchDevice ? (
          <BlockGutterControls
            blockId={blockId}
            content={content}
            isSelected={isSelected}
            onSelect={onSelect}
          />
        ) : (
          <div
            className={cn(
              'block-control-lane relative z-10 flex flex-shrink-0 items-center justify-center min-h-block-line w-(--block-box) text-[length:var(--block-box)]',
              chevronBeside && 'mr-(--block-cell)',
            )}
          >
            <BlockGutterControls
              blockId={blockId}
              content={content}
              dragAttributes={attributes}
              dragListeners={listeners}
              isSelected={isSelected}
              onSelect={onSelect}
            />
          </div>
        )}

        {/* ── Collapse chevron — out of flow, in the cell beside the text, on the first
            line. A tablet's is the frame's first, centred as the larger checkbox of the
            row above is (`--block-mark-center`). ── */}
        {chevronBeside && (
          <div
            className={cn(
              'pointer-events-none absolute top-0 z-10 flex min-h-block-line items-center text-[length:var(--block-box)]',
              isTouchDevice
                ? 'left-[calc(var(--block-frame-pad)+var(--block-mark-center)-var(--block-box)/2)]'
                : 'left-[calc(var(--block-frame-pad)+var(--block-cell))]',
            )}
          >
            <BlockCollapseControl
              blockId={blockId}
              isCollapsed={isCollapsed}
              isTouch={isTouchDevice}
              onToggleCollapse={onToggleCollapse}
            />
          </div>
        )}

        {/* ── Inline controls — task checkbox, leading the block text ── */}
        <BlockInlineControls
          blockId={blockId}
          textId={textId}
          todoState={todoState}
          onSetTodo={onSetTodo}
        />

        {/* ── Property edit popover / key rename ────────────────── */}
        <BlockPropertyEditor
          blockId={blockId}
          editingProp={editingProp}
          setEditingProp={setEditingProp}
          editingKey={editingKey}
          setEditingKey={setEditingKey}
          selectOptions={selectOptions}
          isRefProp={isRefProp}
          refPages={refPages}
          refSearch={refSearch}
          setRefSearch={setRefSearch}
          valueType={valueType}
        />

        {/* ── Block content + below-block metadata row ──────────────── */}
        {/* The content column is a vertical stack: the editor text, then the
            interactive metadata chips (priority, dates, repeat, properties,
            attachments) on their own row beneath it, left-aligned with the
            text (user feedback 2026-06-20). */}
        <div className="flex-1 min-w-0 flex flex-col" data-testid="block-content">
          <div
            className={cn(
              'min-w-0 transition-[text-decoration-color,color] duration-moderate',
              // No highlight of its own: the frame above draws the one editing box.
              // Muted by the token, not by opacity: half opacity measures 3.4:1.
              isClosedTask && !isFocused ? 'line-through text-muted-foreground' : 'no-underline',
            )}
          >
            <EditableBlock
              blockId={blockId}
              textId={textId}
              content={content}
              isFocused={isFocused}
              rovingEditor={rovingEditor}
              onNavigate={onNavigate}
              resolveBlockTitle={resolveBlockTitle}
              resolveTagName={resolveTagName}
              resolveBlockStatus={resolveBlockStatus}
              resolveTagStatus={resolveTagStatus}
              onSelect={onSelect}
            />
          </div>

          <UnsavedMark blockId={blockId} className="self-start" />
          <BlockMetadataRow
            blockId={blockId}
            priority={priority}
            onTogglePriority={onTogglePriority}
            closed={isClosedTask}
            dueDate={dueDate === restingDay ? null : dueDate}
            scheduledDate={scheduledDate === restingDay ? null : scheduledDate}
            onOpenDatePicker={onOpenDatePicker}
            properties={properties}
            tagIds={tagIds}
            filteredProperties={filteredProperties}
            maxInlineProperties={maxInlineProperties}
            attachmentCount={attachmentCount}
            showAttachments={showAttachments}
            onToggleAttachments={onToggleAttachments}
            refCount={refCount}
            onOpenReferences={onZoomIn}
            onEditProp={onEditProp}
            onEditKey={onEditKey}
            onShowProperties={onShowProperties}
            onNavigate={onNavigate}
          />
        </div>

        {/* ── Collapse chevron (a phone's row) — the row's right end,
            first text line, after the text in the tab order as on screen ── */}
        {hasChildren && !chevronBeside && (
          <BlockCollapseControl
            blockId={blockId}
            isCollapsed={isCollapsed}
            isTouch
            atRowEnd
            onToggleCollapse={onToggleCollapse}
          />
        )}
      </div>

      {/* ── Collapsible attachment list ────────────────────────────── */}
      {showAttachments && attachmentCount > 0 && (
        <div className="mt-1 ml-5 border-l-2 border-border/30 pl-3">
          <AttachmentList blockId={blockId} />
        </div>
      )}
    </div>
  )
}

interface SortableBlockProps {
  blockId: string
  content: string
  isFocused: boolean
  /** Depth in the block tree (0 = root level). */
  depth?: number | undefined
  rovingEditor: RovingEditorHandle
  /** Whether this block has something to fold: children, or a heading's section (#7040). */
  hasChildren?: boolean | undefined
  /** Whether this block is currently collapsed. */
  isCollapsed?: boolean | undefined
  /** Current task state: 'TODO', 'DOING', 'DONE', or null/undefined for no task. */
  todoState?: (string | null) | undefined
  /** Priority level: '1' (high), '2' (medium), '3' (low), or null/undefined. */
  priority?: (string | null) | undefined
  /** Due date in YYYY-MM-DD format, or null/undefined if not set. */
  dueDate?: (string | null) | undefined
  /** Scheduled date in YYYY-MM-DD format, or null/undefined if not set. */
  scheduledDate?: (string | null) | undefined
  /** Custom properties to display as inline chips. */
  properties?: InlineProperty[] | undefined
  /** Whether this block is part of a multi-selection. */
  isSelected?: boolean | undefined
}

/**
 * Whether something in the row under the finger takes a sideways drag itself: a wide table, a
 * picture's grip. What the finger hit counts as well as what holds the target, since a button
 * drawn over a scroller is not inside it.
 */
function ownsSidewaysDrag(e: React.TouchEvent<HTMLDivElement>): boolean {
  const row = e.currentTarget
  const touch = e.touches[0]
  const hit = touch ? document.elementsFromPoint(touch.clientX, touch.clientY) : []
  for (let el = e.target as Element | null; el !== null && el !== row; el = el.parentElement) {
    hit.push(el)
  }
  return hit.some((el) => el !== row && row.contains(el) && takesSidewaysDrag(el))
}

/** The menu of a block outside the selection acts on that block alone, so it alone stays marked. */
function dropOtherSelection(blockId: string): void {
  const { selectedBlockIds, clearSelected } = useBlockStore.getState()
  if (selectedBlockIds.length > 0 && !selectedBlockIds.includes(blockId)) clearSelected()
}

/**
 * The row a phone's menu opens on has the focus from now, unless a control has it: the menu, and
 * what is opened from it, give it back there. Back on the page's scroller, TalkBack would read the
 * whole page before anything else.
 */
function focusHeldLine(row: HTMLElement | null): void {
  const line = row?.querySelector<HTMLElement>('[data-testid="block-static"]')
  const focused = document.activeElement
  if (!line || !(focused?.contains(line) || focused?.matches('[data-testid="block-static"]')))
    return
  // For good: what gives the focus back does so after the line has lost it.
  line.tabIndex = -1
  line.focus({ preventScroll: true })
}

function SortableBlockInner({
  blockId,
  content,
  isFocused,
  depth = 0,
  rovingEditor,
  hasChildren = false,
  isCollapsed = false,
  todoState,
  priority,
  dueDate,
  scheduledDate,
  properties,
  isSelected,
}: SortableBlockProps): React.ReactElement {
  const { t } = useTranslation()

  // ── Action / resolver resolution ───────
  // Production and tests both wire callbacks via BlockActionsProvider /
  // BlockResolversProvider — production at the BlockTree boundary,
  // tests via the `<TestBlockActionsOverride>` wrapper. SortableBlock
  // takes none of them as props.
  const actions = useBlockActions()
  const {
    onNavigate,
    onDelete,
    onIndent,
    onDedent,
    onToggleCollapse,
    onSetTodo,
    onOpenDatePicker,
    onInsertEmoji,
    onTogglePriority,
    onShowProperties,
    onSelect,
  } = actions
  // The row does not subscribe to the whole `selectedBlockIds`
  // array: that would re-render EVERY row on any single toggle (a new array
  // ref per mutation → O(N) cascade). The context menu, its only consumer,
  // subscribes to the global selection ITSELF (and only while it's
  // open). The live subscription re-renders
  // the open menu when the selection grows, so bulk mode still engages on the
  // 2nd+ selected block — without a stale snapshot and without the per-row
  // cascade. This row's own visual selected state arrives via the `isSelected`
  // prop (computed once by the parent list).
  const {
    resolveBlockTitle,
    resolveTagName,
    resolveBlockStatus,
    resolveTagStatus,
  }: Partial<BlockResolvers> = useBlockResolvers() ?? {}
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: blockId,
  })

  // ── Context menu + property-edit state ───────────────────────────
  const {
    contextMenu,
    openContextMenu,
    closeContextMenu,
    editingProp,
    setEditingProp,
    editingKey,
    setEditingKey,
  } = useBlockContextMenu()
  const { selectOptions, isRefProp, refPages, refSearch, setRefSearch, valueType } =
    usePropertyDefForEdit(editingProp)
  const blockRef = useRef<HTMLDivElement>(null)

  // Id for the context menu's "Page reference" (`[[ULID]]`). When
  // this block IS a page use its own id; otherwise the containing page id (the
  // block's `page_id`, falling back to the per-page store's root). Read from the
  // per-page store already in scope — no extra IPC. `undefined` (e.g. block not
  // yet loaded) hides the action.
  const pageRefId = usePageBlockStoreOptional((s) => {
    const block = s.blocksById.get(blockId)
    if (block?.block_type === 'page') return blockId
    // `|| undefined` coerces a null/empty root (incl. the no-provider fallback
    // store's empty `rootParentId`) to undefined so the menu hides the action.
    return block?.page_id || s.rootParentId || undefined
  })

  // ── Attachment state ─────────────────────────────────────────────
  // Read counts from the BatchAttachments
  // provider (single source — one IPC per page mount, count derived as
  // `rows.length`). Outside a provider the hook returns null and the
  // count defaults to 0 — matches the previous "no rows yet" rendering.
  const batchAttachments = useBatchAttachments()
  const attachmentCount = batchAttachments?.getCount(blockId) ?? 0
  const refCount = useBlockRefCount(blockId)
  const [showAttachments, setShowAttachments] = useState(false)

  const handleToggleAttachments = useCallback(() => setShowAttachments((prev) => !prev), [])
  const handleEditKey = useCallback(
    (keyInfo: { oldKey: string; value: string }) => setEditingKey(keyInfo),
    [setEditingKey],
  )

  const filteredProperties = useMemo(
    () => (properties ?? []).filter((p) => !isInternalPropertyKey(p.key)),
    [properties],
  )

  // A3: resolve the inline-property cap here so the responsive display
  // contract (how many chips render before the `+N` overflow) is visible at the
  // call site, not buried as a magic number inside BlockInlineControls.
  const isMobile = useIsMobile()
  const maxInlineProperties = getInlinePropertyLimit(isMobile)

  // Keep a ref in sync with isDragging so the long-press setTimeout closure
  // can read the current value without capturing a stale boolean.
  const isDraggingRef = useRef(false)

  // Per-touch gesture arbitration. Once a dnd drag activates or a fired
  // long-press opens the context menu, that gesture
  // CLAIMS the rest of the touch: the row stops feeding the swipe recognizer,
  // so releasing a horizontal drag (or a post-menu drag) cannot ALSO
  // fire indent/outdent/swipe-delete on the same block. A sideways scroller, a
  // resize grip and the open editor's text claim it from the start. Only a
  // fresh single-finger touchstart on the row itself makes it the row's: claimed
  // between touches, one whose start never got here swipes nothing.
  const touchGestureClaimedRef = useRef(true)

  // Id of the page this block belongs to (the per-page store's root). Used by
  // the delete toast's Undo to pin the undo to THIS page's op log. Empty /
  // null outside a provider (isolated renders) — the toast then falls back.
  const pageId = usePageBlockStoreOptional((s) => s.rootParentId)

  // ── Delete with an Undo toast (swipe, context menu) ──────────
  // A full left swipe deletes immediately — best on mobile, where
  // a blocking confirm dialog is worse — but that makes a silent drag
  // destructive. Surface a Gmail-style "Undo" toast as the recoverability net;
  // the context menu's Delete, which removes a whole subtree, takes the same
  // toast.
  // The toast's Undo is pinned to the delete's own ops: a tap on it blurs the
  // editor, whose flush can land an edit on top of the delete.
  const deleteWithUndo = useCallback(
    async (id: string) => {
      if (!onDelete) return
      const page = pageId ? getPageStore(pageId)?.getState() : undefined
      const text = shownText((id === blockId ? content : page?.blocksById.get(id)?.content) ?? '')
      const refs = await onDelete(id)
      // None when it failed, which the store said, or when the block was already gone.
      if (!refs || refs.length === 0) return
      const undo = () => void takeBack(pageId ? [pageId] : [], refs)
      offerUndo(text === '' ? t('block.swipe.deleted') : t('undo.deleted', { text }), refs, undo)
    },
    [onDelete, t, pageId, blockId, content],
  )
  const handleSwipeDelete = useCallback(
    () => void deleteWithUndo(blockId),
    [deleteWithUndo, blockId],
  )
  const menuActions = useMemo(
    () => (onDelete ? { ...actions, onDelete: deleteWithUndo } : actions),
    [actions, onDelete, deleteWithUndo],
  )

  const {
    translateX: swipeTranslateX,
    isRevealed: swipeRevealed,
    thresholdCrossed: swipeThresholdCrossed,
    gestureIntent: swipeGestureIntent,
    handlers: swipeHandlers,
    reset: swipeReset,
  } = useBlockSwipeActions(handleSwipeDelete, {
    // Wire the swipe-to-indent / swipe-to-outdent gestures that
    // `useBlockSwipeActions` implements but were never connected (the call
    // site passed no options, so `onIndent`/`onOutdent` were always
    // undefined → dead gestures). The structural block actions come from the
    // same BlockActions context as delete; gate on their presence so the
    // gesture stays disabled wherever the action isn't wired.
    onIndent: onIndent ? () => void onIndent(blockId) : undefined,
    onOutdent: onDedent ? () => void onDedent(blockId) : undefined,
  })

  // A press anywhere else closes the row a swipe left open.
  useEffect(() => {
    if (!swipeRevealed) return
    const closeOutside = (e: PointerEvent) => {
      if (!blockRef.current?.contains(e.target as Node)) swipeReset()
    }
    document.addEventListener('pointerdown', closeOutside, true)
    return () => document.removeEventListener('pointerdown', closeOutside, true)
  }, [swipeRevealed, swipeReset])

  const isTouchDevice = useIsTouch()
  const phoneLayout = usePhoneLayout()
  const isPhone = isTouchDevice && phoneLayout

  // A fired long-press (or native contextmenu) claims the
  // in-progress touch so a continued drag can't outdent/indent/delete the
  // block behind the open menu. The claim must live HERE (checked by the
  // composed row handlers below): swipe arming happens in moves AFTER the
  // menu opens, so resetting the recognizer once at menu-open is not enough.
  const openContextMenuClaimingGesture = useCallback(
    (x: number, y: number, linkUrl?: string, pageLinkId?: string, clicked?: EventTarget) => {
      touchGestureClaimedRef.current = true
      swipeReset()
      // Not after a hold: the blocks a finger ticked stay ticked.
      if (clicked !== undefined) dropOtherSelection(blockId)
      // Read now: once open, the menu can lie over the clicked text.
      const text =
        clicked instanceof Element ? clicked.closest('[data-testid="block-static"]') : null
      const caret = text === null ? null : textPointAtClick(text, content, x, y)
      // The Menu key's event is on the editor, at the caret; a click elsewhere in it is not on the
      // caret's link.
      const editor = clicked && isInsideEditableText(clicked) ? rovingEditor.editor : null
      const at = editor?.view.posAtCoords({ left: x, top: y })?.pos
      const { from, to } = editor?.state.selection ?? { from: 0, to: 0 }
      const atCaret = editor !== null && at !== undefined && from <= at && at <= to
      const link = pageLinkId ?? (atCaret ? linkAtCaret(editor.state) : null) ?? undefined
      if (isPhone) focusHeldLine(blockRef.current)
      openContextMenu(x, y, linkUrl, link, caret ?? undefined)
    },
    [openContextMenu, swipeReset, content, blockId, rovingEditor.editor, isPhone],
  )

  const {
    handleTouchStart,
    handleTouchEnd,
    handleTouchMove,
    handleTouchCancel,
    handleContextMenu,
  } = useBlockTouchLongPress({ openContextMenu: openContextMenuClaimingGesture, isDraggingRef })

  const chevronBeside = hasChildren && !isPhone
  // The grip's and the chevron's.
  const frameCells = (isTouchDevice ? 0 : 1) + (chevronBeside ? 1 : 0)
  const isBeingRead = useIsBlockBeingRead(blockId)

  // On touch, while blocks are being picked, a tap anywhere on the row ticks it: its text,
  // links, chips and checkboxes are for a row of their own again after that.
  const handleClickCapture = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isTouchDevice || !onSelect || !selectIsPicking(useBlockStore.getState())) return
    // The block menu's clicks arrive here through the React tree.
    const target = e.target as Element
    if (!e.currentTarget.contains(target)) return
    // A swipe opened it, and it still deletes the row.
    if (target.closest('[data-swipe-delete]') !== null) return
    e.preventDefault()
    e.stopPropagation()
    onSelect(blockId, 'toggle')
  }

  useEffect(() => {
    isDraggingRef.current = isDragging
    if (isDragging) {
      // The dnd drag claims the in-progress touch gesture. The
      // touch stream keeps targeting this row for the whole drag, so without
      // the claim the swipe recognizer armed on the drag's horizontal moves
      // and its release ALSO fired indent/outdent/delete on the moved block.
      touchGestureClaimedRef.current = true
      swipeReset()
    }
  }, [isDragging, swipeReset])

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    // The row being dragged is an empty place of its own height: its text is on the ghost.
    opacity: isDragging ? 0 : 1,
    paddingLeft: depth > 0 ? `calc(var(--indent-width) * ${depth})` : undefined,
  }

  return (
    <div
      ref={(node) => {
        setNodeRef(node)
        ;(blockRef as React.RefObject<HTMLDivElement | null>).current = node
      }}
      style={style}
      data-block-id={blockId}
      data-testid="sortable-block"
      // The block *Read aloud* is speaking (`index.css`).
      data-reading={isBeingRead ? '' : undefined}
      className={cn(
        'sortable-block group relative flex items-center gap-1 max-sm:items-start min-w-0',
        // Suppress the iOS/Android long-press text-selection
        // magnifier / callout that otherwise competes with the 400ms
        // long-press context menu. Only applied on coarse pointers so
        // desktop text-selection within static blocks still works.
        'coarse:[-webkit-touch-callout:none]',
        // Keep ONLY the `block-active` class on the row: the
        // `[.block-active_&]` gutter-reveal selector depends on it being an
        // ancestor of the gutter buttons. The editing box is drawn on the
        // frame below (`block-editing`).
        isFocused && 'block-active',
      )}
      onTouchStart={(e) => {
        // The touches in a viewer the block opened arrive here through the React tree.
        if (!e.currentTarget.contains(e.target as Element)) return
        // A second finger landing mid-gesture must NOT un-claim it, and a
        // touchstart during an active drag keeps the drag's claim.
        if (e.touches.length === 1 && !isDraggingRef.current) {
          touchGestureClaimedRef.current = isInsideEditableText(e.target) || ownsSidewaysDrag(e)
        }
        // On a phone a hold on a `((ref))` chip is the peek's: neither
        // the menu nor the drag starts from it. A hold on the checkbox opens its own menu.
        const ownHold =
          (isPhone && isOnBlockRefChip(e.target)) ||
          (e.target as Element).closest('.task-marker') !== null
        if (!ownHold) handleTouchStart(e)
        swipeHandlers.onTouchStart(e)
        // The row is the touch drag activator (dnd-kit TouchSensor: hold, then
        // move), sharing the long-press hook's delay and tolerance — one hold,
        // then the finger decides. Only the activator is wired, never dnd-kit's
        // `attributes` or keyboard listener: a keydown bubbling up from the
        // editor must not start a keyboard drag. Inside the mounted editor a
        // hold is the native text selection, so the drag stays out of it too.
        if (isTouchDevice && !ownHold && !isInsideEditableText(e.target)) {
          listeners?.['onTouchStart']?.(e)
        }
      }}
      onTouchEnd={(e) => {
        handleTouchEnd(e)
        // Findings 33/35 — a drag or fired long-press claimed this touch: its
        // release must not dispatch the swipe bands (indent/outdent/delete).
        if (!touchGestureClaimedRef.current) swipeHandlers.onTouchEnd()
        touchGestureClaimedRef.current = true
      }}
      onTouchMove={(e) => {
        handleTouchMove(e)
        // Findings 33/35 — post-claim moves must not (re-)arm the recognizer.
        if (!touchGestureClaimedRef.current) swipeHandlers.onTouchMove(e)
      }}
      onTouchCancel={() => {
        // No `touchend` follows a touch the system takes away (a scroll, a call).
        handleTouchCancel()
        swipeReset()
        touchGestureClaimedRef.current = true
      }}
      onContextMenu={(e) => {
        // A viewer's, as the touches above: its picture has the webview's own menu.
        if (!e.currentTarget.contains(e.target as Element)) return
        const { nativeEvent } = e
        if (nativeEvent instanceof BlockMenuRequest) {
          e.preventDefault()
          const { clientX, clientY, turnInto } = nativeEvent
          dropOtherSelection(blockId)
          openContextMenu(clientX, clientY, undefined, undefined, undefined, turnInto)
        } else handleContextMenu(e)
      }}
      onClickCapture={handleClickCapture}
    >
      {/* Mobile swipe affordances (delete/indent/outdent backdrops). Gated on
          `isTouchDevice` here so the component renders nothing on fine
          pointers; the per-gesture conditionals live inside it. */}
      {isTouchDevice && (
        <SwipeAffordances
          blockId={blockId}
          onDelete={onDelete && ((id) => void deleteWithUndo(id))}
          onIndent={onIndent}
          onDedent={onDedent}
          gestureIntent={swipeGestureIntent}
          thresholdCrossed={swipeThresholdCrossed}
          onReset={swipeReset}
        />
      )}

      <IndentGuides depth={depth} frameCells={frameCells} />

      {/* Sliding content wrapper (gutter + inline controls + editor body +
          attachment list). Extracted to a pure subcomponent so its branchy
          presentational logic doesn't inflate `SortableBlockInner`. */}
      <SortableBlockBody
        blockId={blockId}
        content={content}
        isFocused={isFocused}
        isTouchDevice={isTouchDevice}
        chevronBeside={chevronBeside}
        frameCells={frameCells}
        swipeTranslateX={swipeTranslateX}
        menuOpen={contextMenu !== null}
        hasChildren={hasChildren}
        isCollapsed={isCollapsed}
        todoState={todoState}
        priority={priority}
        dueDate={dueDate}
        scheduledDate={scheduledDate}
        properties={properties}
        filteredProperties={filteredProperties}
        maxInlineProperties={maxInlineProperties}
        isSelected={isSelected}
        attachmentCount={attachmentCount}
        refCount={refCount}
        onZoomIn={actions.onZoomIn}
        showAttachments={showAttachments}
        rovingEditor={rovingEditor}
        attributes={attributes}
        listeners={listeners}
        onSelect={onSelect}
        onToggleCollapse={onToggleCollapse}
        onSetTodo={onSetTodo}
        onOpenDatePicker={onOpenDatePicker}
        onTogglePriority={onTogglePriority}
        onShowProperties={onShowProperties}
        onNavigate={onNavigate}
        onToggleAttachments={handleToggleAttachments}
        onEditProp={setEditingProp}
        onEditKey={handleEditKey}
        resolveBlockTitle={resolveBlockTitle}
        resolveTagName={resolveTagName}
        resolveBlockStatus={resolveBlockStatus}
        resolveTagStatus={resolveTagStatus}
        editingProp={editingProp}
        setEditingProp={setEditingProp}
        editingKey={editingKey}
        setEditingKey={setEditingKey}
        selectOptions={selectOptions}
        isRefProp={isRefProp}
        refPages={refPages}
        refSearch={refSearch}
        setRefSearch={setRefSearch}
        valueType={valueType}
      />

      {/* ── Context menu (long-press / right-click) ───────────────── */}
      {contextMenu && (
        <BlockContextMenu
          blockId={blockId}
          position={contextMenu}
          onClose={closeContextMenu}
          triggerRef={blockRef}
          // Forward the whole action bag instead of re-drilling each callback.
          actions={{
            ...menuActions,
            onInsertEmoji:
              onInsertEmoji !== undefined && takesEmoji(content)
                ? (id) => onInsertEmoji(id, contextMenu.caret)
                : undefined,
          }}
          // The menu reads the active multi-selection from the
          // store itself (it's the only consumer and only mounts while open),
          // so `selectedBlockIds` is not threaded through here. Bulk mode
          // (Delete / TODO / Priority / Move across the WHOLE selection) still
          // engages via the menu's own live subscription.
          activeBlockType={detectBlockType(content)}
          hasChildren={hasChildren}
          isCollapsed={isCollapsed}
          todoState={todoState}
          priority={priority}
          dueDate={dueDate}
          linkUrl={contextMenu.linkUrl}
          pageLinkId={contextMenu.pageLinkId}
          // Resolved page-reference id for "Page reference".
          pageRefId={pageRefId}
          opensTurnInto={contextMenu.turnInto}
        />
      )}
    </div>
  )
}

export const SortableBlock = React.memo(SortableBlockInner)
SortableBlock.displayName = 'SortableBlock'
