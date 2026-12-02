/**
 * SortableBlock — drag-and-drop wrapper for blocks using @dnd-kit (p2-t9).
 *
 * Wraps EditableBlock with sortable behavior. A row's first glyph, its task
 * checkbox or its text, starts the column's edge, and what leads it hangs left
 * of that edge (`--block-hang`, `index.css`, #7040). Layout:
 * - Desktop: a narrow control lane (grip handle, hover-gated; the multi-select
 *   checkbox while a selection is active), then a parent's collapse chevron,
 *   just left of the edge, then the task checkbox, then the text.
 * - Touch: no lane. The chevron, the task checkbox, then the text; on a phone a
 *   top-level parent's chevron ends the row instead, as the margin left of its
 *   text cannot hold a 44 px target. The row itself takes the one touch
 *   gesture: hold, then drag to move or release to open the menu (#5332 item 10).
 * - Below-block metadata row: priority badge, due / scheduled chips, repeat
 *   indicator, property chips and the attachment badge, left-aligned under the
 *   text and always visible.
 * - A faint indent guide per nesting level, under the chevron of the block it
 *   hangs from.
 * - One frame around all of it, which draws the editing box: it holds the grip
 *   and the chevron, as page mode's frame does.
 *
 *   Desktop:          ( [grip] [chevron?] | [checkbox] [content]          )
 *                     (                                [metadata row]     )
 *   Touch:            (        [chevron?] | [checkbox] [content]          )
 *                     (                                [metadata row]     )
 *   Phone, top level: (                   | [checkbox] [content] [chevron?] )
 *                     (                                [metadata row]     )
 *
 * History, Delete, Zoom and the indent/dedent + move ops live in the
 * right-click / long-press context menu (touch-friendly), not the gutter.
 */

import type { DraggableAttributes, DraggableSyntheticListeners } from '@dnd-kit/core'
import { useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { IndentDecrease, IndentIncrease, Trash2 } from 'lucide-react'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { AttachmentList } from '@/components/attachments/AttachmentList'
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
import { EditableBlock } from '@/components/editor/EditableBlock'
import { RESCHEDULE_DRAG_TYPE } from '@/components/journal/RescheduleDropZone'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import { useBatchAttachments } from '@/hooks/useBatchAttachments'
import { useBlockRefCount } from '@/hooks/useBlockRefCounts'
import { isOnBlockRefChip } from '@/hooks/useBlockRefPeek'
import type { InlineProperty } from '@/hooks/useExtraBlockProperties'
import { useIsMobile } from '@/hooks/useIsMobile'
import { useIsTouch } from '@/hooks/useIsTouch'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { usePropertyDefForEdit } from '@/hooks/usePropertyDefForEdit'
import { useIsBlockBeingRead } from '@/hooks/useReadAloud'
import { useRescheduleDragSourceEnabled } from '@/hooks/useRescheduleDragSource'
import { performActivePageUndo } from '@/hooks/useUndoShortcuts'
import { detectBlockType } from '@/lib/block-type-convert'
import { isInternalPropertyKey } from '@/lib/block-utils'
import { notify } from '@/lib/notify'
import { isInsideEditableText } from '@/lib/touch-press'
import { cn } from '@/lib/utils'
import { getPageStore, usePageBlockStoreOptional } from '@/stores/page-blocks'
import { useUndoStore } from '@/stores/undo'

/** Pixels of left padding per depth level. */
export const INDENT_WIDTH = 24

/**
 * The mobile swipe-gesture affordances (delete backdrop, indent/outdent
 * accents) plus the sr-only gesture description. Extracted to a pure
 * module-level component so the conditional backdrops don't inflate
 * `SortableBlockInner`'s cyclomatic complexity. Each backdrop renders only when
 * its gesture is the active `gestureIntent`, exactly as before. All branches
 * are already gated on `isTouchDevice` by the caller, so this renders nothing
 * on fine pointers.
 */
function SwipeAffordances({
  blockId,
  swipeRowDescId,
  onDelete,
  onIndent,
  onDedent,
  gestureIntent,
  thresholdCrossed,
  onReset,
}: {
  blockId: string
  swipeRowDescId: string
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
      {/* #1349: sr-only description target for the swipe gesture, referenced
            by the row's `aria-describedby`. */}
      {onDelete && (
        <span id={swipeRowDescId} className="sr-only">
          {t('block.swipeRowDescription')}
        </span>
      )}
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
          data-testid="swipe-delete-action"
          data-threshold-crossed={thresholdCrossed ? 'true' : 'false'}
        >
          <button
            type="button"
            aria-label={t('block.delete')}
            className="flex items-center justify-center h-full"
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
 * One faint line per ancestor (`guides`), each under that ancestor's chevron:
 * the chevron's centre, half its width left of the ancestor's first glyph,
 * which starts past the ancestor's hang, depth and the tasks above it. A
 * phone's top-level parent keeps its guide there, its chevron ending its row.
 */
function IndentGuides({ guides }: { guides: string }): React.ReactElement | null {
  if (guides === '') return null
  return (
    <>
      {guides.split(' ').map((tasks, level) => (
        <span
          // oxlint-disable-next-line react/no-array-index-key -- a level is its position; the list only grows or shrinks at its end
          key={level}
          aria-hidden="true"
          data-testid="indent-guide"
          className="indent-guide"
          style={{
            left: `calc(var(--block-hang) + var(--indent-width) * ${level} + var(--block-tree-task-shift) * ${tasks} - 0.5rem - 0.5px)`,
          }}
        />
      ))}
    </>
  )
}

interface SortableBlockBodyProps extends ResolverProps, PropertyEditorProps {
  blockId: string
  content: string
  isFocused: boolean
  isTouchDevice: boolean
  /** Touch in a phone's layout: a top-level row's chevron ends the row (`BlockCollapseControl`'s `atRowEnd`). */
  isPhone: boolean
  depth: number
  swipeTranslateX: number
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
  onToggleTodo?: ((blockId: string) => void | Promise<void>) | undefined
  onOpenDatePicker?: ((blockId: string, mode: 'due' | 'schedule') => void) | undefined
  onTogglePriority?: ((blockId: string) => void | Promise<void>) | undefined
  onShowProperties?: ((blockId: string) => void) | undefined
  onNavigate?: ((id: string) => void) | undefined
  onToggleAttachments: () => void
  onEditProp: (prop: { key: string; value: string }) => void
  onEditKey: (keyInfo: { oldKey: string; value: string }) => void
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
  const {
    blockId,
    content,
    isFocused,
    isTouchDevice,
    isPhone,
    depth,
    swipeTranslateX,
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
    onToggleTodo,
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

  const isSliding = isTouchDevice && swipeTranslateX !== 0
  const chevronAtRowEnd = isPhone && depth === 0
  const isClosedTask = todoState === 'DONE' || todoState === 'CANCELLED'

  return (
    <div
      className={cn(
        // `items-start` + the controls' `min-h-block-line` (the first text
        // line box) keep the leading controls on the FIRST text line (#5332).
        'relative flex items-start gap-(--block-gap) w-full max-sm:flex-wrap max-sm:gap-x-1 max-sm:gap-y-1.5 min-w-0',
        // #1347: token-driven transition (respects prefers-reduced-motion).
        isSliding && 'swipe-content-sliding',
      )}
      data-testid="swipe-content"
      style={{
        transform: isSliding ? `translateX(${swipeTranslateX}px)` : undefined,
      }}
    >
      {/* The row's frame: everything the block shows, the grip and the chevron
            that hang left of its text included, so the editing box holds them
            and starts where page mode's frame does (`page-mode-frame`). It
            draws the editing box while the block is edited and the cursor
            row's ring; a selected block shows only its checked selection
            checkbox. The ring shows on `:focus` once a key was pressed
            (`key-led`, `src/lib/input-modality.ts`), never after a Ctrl+Click
            or on a touch device without a keyboard; not `:focus-visible`:
            Chromium does not count a Ctrl chord as keyboard use, so after a
            click into a block, Ctrl+Space and Ctrl+Arrow would move an
            unmarked cursor. Both inset: on a phone the frame starts at the
            column's edge, which cuts off a ring drawn outside it. */}
      <div
        className={cn(
          'relative flex flex-1 min-w-0 items-start gap-(--block-gap) rounded-md ring-inset key-led:group-focus/row:ring-[3px] key-led:group-focus/row:ring-ring',
          isFocused && 'block-editing',
          // A phone's top-level frame would start at the screen's edge, its
          // chevron ending the row: it moves right, its content where it was,
          // and on the right it stops at the pane's padding, as far from the
          // scrollbar, which overlays that padding, as from the left edge.
          isPhone && depth === 0 && 'ml-2 [&>:first-child]:-ml-2',
        )}
        data-testid="block-frame"
      >
        {/* ── Leading control lane (desktop) — drag handle ── */}
        {/* `justify-end` keeps the grip hugging the chevron's slot. Touch
            reserves nothing: the row is the drag activator, so only the
            multi-select checkbox renders here, and only while a selection is
            active. */}
        {isTouchDevice ? (
          <BlockGutterControls blockId={blockId} isSelected={isSelected} onSelect={onSelect} />
        ) : (
          <div className="block-control-lane relative z-10 flex flex-shrink-0 items-center justify-end min-h-block-line min-w-(--block-lane)">
            <BlockGutterControls
              blockId={blockId}
              dragAttributes={attributes}
              dragListeners={listeners}
              isSelected={isSelected}
              onSelect={onSelect}
            />
          </div>
        )}

        {/* ── Collapse chevron — out of flow, in the text box's inset just left
            of the first glyph (`--block-hang`), on the first line. A touch
            row's selection checkbox sits in flow before the text and moves it
            right by its touch-target slot and the gap, so the chevron moves with it. ── */}
        {hasChildren && !chevronAtRowEnd && (
          <div className="pointer-events-none absolute top-0 z-10 left-[calc(var(--block-hang)-1rem)] [.touch-select-slot~&]:left-[calc(var(--block-hang)-1rem+var(--touch-target)+var(--block-gap))] flex min-h-block-line items-center">
            <BlockCollapseControl
              blockId={blockId}
              isCollapsed={isCollapsed}
              isTouch={isTouchDevice}
              onToggleCollapse={onToggleCollapse}
            />
          </div>
        )}

        {/* ── Inline controls — task checkbox, leading the block text ── */}
        <BlockInlineControls blockId={blockId} todoState={todoState} onToggleTodo={onToggleTodo} />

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
              // No highlight of its own: the frame above draws the one editing box (#1243).
              // Muted by the token, not by opacity: half opacity measures 3.4:1.
              isClosedTask && !isFocused ? 'line-through text-muted-foreground' : 'no-underline',
            )}
            // #2770 — explicitly opt the editable text OUT of the row's native
            // reschedule-drag (see `rescheduleDragEnabled` on the outer row
            // div). Without this, starting a mouse-drag to SELECT text inside
            // the ProseMirror editor could instead be interpreted as the start
            // of a native HTML5 drag from the row ancestor in browsers that
            // resolve drag-vs-select ambiguously.
            draggable={false}
          >
            <EditableBlock
              blockId={blockId}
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

          <BlockMetadataRow
            blockId={blockId}
            priority={priority}
            onTogglePriority={onTogglePriority}
            dueDate={dueDate}
            scheduledDate={scheduledDate}
            onOpenDatePicker={onOpenDatePicker}
            properties={properties}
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

        {/* ── Collapse chevron (a phone's top-level row) — the row's right end,
            first text line, after the text in the tab order as on screen ── */}
        {hasChildren && chevronAtRowEnd && (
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
  /** How many of its ancestors are tasks: its text starts past that many checkboxes. */
  tasksAbove?: number | undefined
  /**
   * Its ancestors' `tasksAbove`, outermost first, space-separated: one indent
   * guide each, under that ancestor's chevron. Empty at the root.
   */
  guides?: string | undefined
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

function SortableBlockInner({
  blockId,
  content,
  isFocused,
  depth = 0,
  tasksAbove,
  guides = '',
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

  // ── Action / resolver resolution (+ D-1) ───────
  // Production and tests both wire callbacks via BlockActionsProvider /
  // BlockResolversProvider — production at the BlockTree boundary,
  // tests via the `<TestBlockActionsOverride>` wrapper. SortableBlock
  // no longer accepts these as props (D-1 dropped 14 action + 4
  // resolver props from the interface).
  const actions = useBlockActions()
  const {
    onNavigate,
    onDelete,
    onIndent,
    onDedent,
    onToggleCollapse,
    onToggleTodo,
    onOpenDatePicker,
    onTogglePriority,
    onShowProperties,
    onSelect,
  } = actions
  // #1018 — the row no longer subscribes to the whole `selectedBlockIds`
  // array. Doing so re-rendered EVERY row on any single toggle (a new array
  // ref per mutation → O(N) cascade). The only consumer was the context menu,
  // which now subscribes to the global selection ITSELF (and only while it's
  // open). That keeps the Fix 6 correctness — the live subscription re-renders
  // the open menu when the selection grows, so bulk mode still engages on the
  // 2nd+ selected block — without a stale snapshot and without the per-row
  // cascade. This row's own visual selected state arrives via the `isSelected`
  // prop (computed once by the parent list).
  // Zoom is now reached only via the context menu (the inline zoom bullet was
  // removed, 2026-06-20). It is available for EVERY block — including leaves —
  // mirroring the old bullet's any-block zoom, so `onZoomIn` flows through the
  // action bag ungated.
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

  // #1445 — id for the context menu's "Copy page reference" (`[[ULID]]`). When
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

  // A3 (#1021): resolve the inline-property cap here so the responsive display
  // contract (how many chips render before the `+N` overflow) is visible at the
  // call site, not buried as a magic number inside BlockInlineControls.
  const isMobile = useIsMobile()
  const maxInlineProperties = getInlinePropertyLimit(isMobile)

  // Keep a ref in sync with isDragging so the long-press setTimeout closure
  // can read the current value without capturing a stale boolean.
  const isDraggingRef = useRef(false)

  // Findings 33/35 — per-touch gesture arbitration. Once a dnd drag activates
  // (33) or a fired long-press opens the context menu (35), that gesture
  // CLAIMS the rest of the touch: the row stops feeding the swipe recognizer,
  // so releasing a horizontal drag (or a post-menu drag) can no longer ALSO
  // fire indent/outdent/swipe-delete on the same block. Reset by the next
  // fresh single-finger touchstart.
  const touchGestureClaimedRef = useRef(false)

  // Id of the page this block belongs to (the per-page store's root). Used by
  // the delete toast's Undo to pin the undo to THIS page's op log. Empty /
  // null outside a provider (isolated renders) — the toast then falls back.
  const pageId = usePageBlockStoreOptional((s) => s.rootParentId)

  // ── Delete with an Undo toast (swipe, context menu) ──────────
  // #927 f7: a 200 px left-swipe deletes immediately — best on mobile, where
  // a blocking confirm dialog is worse — but that makes a silent 200 px drag
  // destructive. Surface a Gmail-style "Undo" toast as the recoverability net;
  // the context menu's Delete, which removes a whole subtree, takes the same
  // toast (#6547).
  // Finding 42: the toast's Undo is pinned to the delete op it promises to
  // reverse (`useUndoStore.getState().undoDeleteOf`, #2901) — a positional
  // depth-0 undo could instead revert the edit op that the tap's own editor
  // blur-flush lands on top of the delete. Outside a page store (no pageId)
  // it falls back to the shared active-page undo the keyboard Ctrl+Z uses.
  const deleteWithUndo = useCallback(
    (id: string) => {
      if (!onDelete) return
      void onDelete(id)
      notify(t('block.swipe.deleted'), {
        duration: 5000,
        action: {
          label: t('action.undo'),
          onClick: () => {
            if (pageId) {
              void useUndoStore
                .getState()
                .undoDeleteOf(pageId, id, () => getPageStore(pageId)?.getState().load())
            } else {
              void performActivePageUndo()
            }
          },
        },
      })
    },
    [onDelete, t, pageId],
  )
  const handleSwipeDelete = useCallback(() => deleteWithUndo(blockId), [deleteWithUndo, blockId])
  const menuActions = useMemo(
    () => (onDelete ? { ...actions, onDelete: deleteWithUndo } : actions),
    [actions, onDelete, deleteWithUndo],
  )

  const {
    translateX: swipeTranslateX,
    thresholdCrossed: swipeThresholdCrossed,
    gestureIntent: swipeGestureIntent,
    handlers: swipeHandlers,
    reset: swipeReset,
  } = useBlockSwipeActions(handleSwipeDelete, {
    // #1346: wire the swipe-to-indent / swipe-to-outdent gestures that
    // `useBlockSwipeActions` implements but were never connected (the call
    // site passed no options, so `onIndent`/`onOutdent` were always
    // undefined → dead gestures). The structural block actions come from the
    // same BlockActions context as delete; gate on their presence so the
    // gesture stays disabled wherever the action isn't wired.
    onIndent: onIndent ? () => void onIndent(blockId) : undefined,
    onOutdent: onDedent ? () => void onDedent(blockId) : undefined,
  })

  // Finding 35 — a fired long-press (or native contextmenu) claims the
  // in-progress touch so a continued drag can't outdent/indent/delete the
  // block behind the open menu. The claim must live HERE (checked by the
  // composed row handlers below): swipe arming happens in moves AFTER the
  // menu opens, so resetting the recognizer once at menu-open is not enough.
  const openContextMenuClaimingGesture = useCallback(
    (x: number, y: number, linkUrl?: string, pageLinkId?: string) => {
      touchGestureClaimedRef.current = true
      swipeReset()
      openContextMenu(x, y, linkUrl, pageLinkId)
    },
    [openContextMenu, swipeReset],
  )

  const { handleTouchStart, handleTouchEnd, handleTouchMove, handleContextMenu } =
    useBlockTouchLongPress({ openContextMenu: openContextMenuClaimingGesture, isDraggingRef })

  const isTouchDevice = useIsTouch()
  const phoneLayout = usePhoneLayout()
  const isPhone = isTouchDevice && phoneLayout
  const isBeingRead = useIsBlockBeingRead(blockId)
  // #1349: stable id for the sr-only swipe-gesture description (per block).
  const swipeRowDescId = `swipe-row-desc-${blockId}`

  // #2770 — F-32 reschedule-by-drag, reachable from a real row. Only the
  // ROW ITSELF (this component's outer element, below) becomes a native
  // HTML5 drag source, and only inside `WeeklyView`'s
  // `RescheduleDragSourceProvider` (default `false` everywhere else —
  // DailyView, the page editor, StreamView, MonthlyView are unaffected).
  // Native drag is desktop-only ("Drag-and-drop is intentionally
  // pointer-only", RescheduleDropZone.tsx): touch already has its own
  // gesture vocabulary here (swipe-to-delete/indent/outdent, hold-then-drag
  // or hold-then-release for the menu), so gating this off on
  // `isTouchDevice` avoids adding a THIRD gesture system to that mix.
  // dnd-kit's desktop reorder drag is unaffected: its listeners are scoped
  // to the grip handle button only (`BlockGutterControls`), which explicitly
  // opts itself OUT of native drag (`draggable={false}`) so the two systems
  // never race on the same element.
  // #2825 — reschedule-by-drag sets a `due_date`, which is only meaningful on
  // a task block. Require `todoState` (non-null/undefined) so plain text /
  // heading rows stay reorder-only and can't be dragged into acquiring a due
  // date they have no field for. A block with a `dueDate` but no `todoState`
  // is not possible today (due dates are task metadata), so this predicate
  // doesn't need to special-case that combination.
  const rescheduleDragEnabled =
    useRescheduleDragSourceEnabled() && !isTouchDevice && todoState != null
  const handleRescheduleDragStart = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      e.dataTransfer.setData(RESCHEDULE_DRAG_TYPE, blockId)
      e.dataTransfer.effectAllowed = 'move'
    },
    [blockId],
  )

  useEffect(() => {
    isDraggingRef.current = isDragging
    if (isDragging) {
      // Finding 33 — the dnd drag claims the in-progress touch gesture. The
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
    // Fade the source row hard during drag so it reads as a "lifted"
    // placeholder rather than competing with the new position.
    opacity: isDragging ? 0.4 : 1,
    paddingLeft:
      depth > 0
        ? `calc(var(--indent-width) * ${depth} + var(--block-tree-task-shift) * ${tasksAbove})`
        : undefined,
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
      // #5745 — the block *Read aloud* is speaking (`index.css`).
      data-reading={isBeingRead ? '' : undefined}
      // #2770 — native HTML5 reschedule-drag source (WeeklyView only, see
      // `rescheduleDragEnabled` above). `undefined` rather than `false` when
      // disabled so this never overrides an ancestor's own `draggable`
      // (there isn't one today, but this keeps the row's default browser
      // draggability — none, for a plain `<div>` — intact rather than
      // pinning it to `false`).
      draggable={rescheduleDragEnabled || undefined}
      onDragStart={rescheduleDragEnabled ? handleRescheduleDragStart : undefined}
      // B (#216): describe the swipe-to-delete gesture for assistive tech.
      // The swipe handlers only do anything on coarse pointers and only
      // when a delete handler is wired up, so scope the description the same way.
      // #1349: reference an sr-only span via `aria-describedby` (the codebase's
      // standard) rather than the raw `aria-description` attribute, whose
      // screen-reader support is limited/inconsistent.
      {...(isTouchDevice && onDelete ? { 'aria-describedby': swipeRowDescId } : {})}
      className={cn(
        'sortable-block group relative flex items-center gap-1 max-sm:items-start min-w-0',
        // Suppress the iOS/Android long-press text-selection
        // magnifier / callout that otherwise competes with the 400ms
        // long-press context menu. Only applied on coarse pointers so
        // desktop text-selection within static blocks still works.
        'coarse:[-webkit-touch-callout:none]',
        // #1232 — keep ONLY the `block-active` class on the row: the
        // `[.block-active_&]` gutter-reveal selector depends on it being an
        // ancestor of the gutter buttons. The visual highlight (warm-grey tint
        // + flush primary accent bar) moves onto the editor body below so it
        // wraps the editor, never the gutter controls.
        isFocused && 'block-active',
        // Lifted-placeholder affordance: dashed outline marks the
        // source row's origin while the overlay floats elsewhere.
        isDragging && 'outline-dashed outline-1 outline-border rounded-sm',
      )}
      onTouchStart={(e) => {
        // A fresh single-finger touch starts an unclaimed gesture. A second
        // finger landing mid-gesture must NOT un-claim it, and a touchstart
        // during an active drag keeps the drag's claim.
        if (e.touches.length === 1 && !isDraggingRef.current) {
          touchGestureClaimedRef.current = false
        }
        // On a phone a hold on a `((ref))` chip is the peek's (#6746): neither
        // the menu nor the drag starts from it.
        const chipHold = isPhone && isOnBlockRefChip(e.target)
        if (!chipHold) handleTouchStart(e)
        swipeHandlers.onTouchStart(e)
        // The row is the touch drag activator (dnd-kit TouchSensor: hold, then
        // move), sharing the long-press hook's delay and tolerance — one hold,
        // then the finger decides. Only the activator is wired, never dnd-kit's
        // `attributes` or keyboard listener: a keydown bubbling up from the
        // editor must not start a keyboard drag. Inside the mounted editor a
        // hold is the native text selection, so the drag stays out of it too.
        if (isTouchDevice && !chipHold && !isInsideEditableText(e.target)) {
          listeners?.['onTouchStart']?.(e)
        }
      }}
      onTouchEnd={(e) => {
        handleTouchEnd(e)
        // Findings 33/35 — a drag or fired long-press claimed this touch: its
        // release must not dispatch the swipe bands (indent/outdent/delete).
        if (!touchGestureClaimedRef.current) swipeHandlers.onTouchEnd()
      }}
      onTouchMove={(e) => {
        handleTouchMove(e)
        // Findings 33/35 — post-claim moves must not (re-)arm the recognizer.
        if (!touchGestureClaimedRef.current) swipeHandlers.onTouchMove(e)
      }}
      onContextMenu={handleContextMenu}
    >
      {/* Mobile swipe affordances (sr-only description + delete/indent/outdent
          backdrops). Gated on `isTouchDevice` here so the component renders
          nothing on fine pointers; the per-gesture conditionals live inside it. */}
      {isTouchDevice && (
        <SwipeAffordances
          blockId={blockId}
          swipeRowDescId={swipeRowDescId}
          onDelete={onDelete && deleteWithUndo}
          onIndent={onIndent}
          onDedent={onDedent}
          gestureIntent={swipeGestureIntent}
          thresholdCrossed={swipeThresholdCrossed}
          onReset={swipeReset}
        />
      )}

      <IndentGuides guides={guides} />

      {/* Sliding content wrapper (gutter + inline controls + editor body +
          attachment list). Extracted to a pure subcomponent so its branchy
          presentational logic doesn't inflate `SortableBlockInner`. */}
      <SortableBlockBody
        blockId={blockId}
        content={content}
        isFocused={isFocused}
        isTouchDevice={isTouchDevice}
        isPhone={isPhone}
        depth={depth}
        swipeTranslateX={swipeTranslateX}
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
        onToggleTodo={onToggleTodo}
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
          // A2 (#1020) — forward the whole action bag instead of re-drilling
          // each callback. `onZoomIn` flows through ungated: zoom is now a
          // menu-only action available for every block, including leaves
          // (2026-06-20, replacing the removed any-block zoom bullet).
          actions={menuActions}
          // Fix 6 / #1018 — the menu reads the active multi-selection from the
          // store itself (it's the only consumer and only mounts while open),
          // so we no longer thread `selectedBlockIds` through here. Bulk mode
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
          // #1445 — resolved page-reference id for "Copy page reference".
          pageRefId={pageRefId}
        />
      )}
    </div>
  )
}

export const SortableBlock = React.memo(SortableBlockInner)
SortableBlock.displayName = 'SortableBlock'
