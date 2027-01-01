/**
 * TableHandles — the controls on a table the caret is in, in block mode's
 * roving editor and page mode's document alike.
 *
 * - A handle on the caret's row (on the table's left edge) and one on its column (on
 *   the top edge). A press opens the row's or the column's operations
 *   (`TableOpsSelector`); a drag moves the row or column to where it is dropped. The
 *   header row has no move: a Markdown table's first row is its header.
 * - *Add row* under the last row and *Add column* after the last column.
 *
 * Each control lies wholly outside the table's edge, so none takes a click meant for a
 * cell. A touch phone has no room for that beside the table, so it draws none: the
 * toolbar's Table menu lists the same operations there.
 *
 * The controls are fixed-position over the editor, in a portal marked
 * `data-editor-portal`; a press never takes focus from the editor, so the caret the
 * operations act on stays put. React bubbles a portal's events to the block they are
 * rendered from, whose row starts a swipe or a block drag on touch, so they stop at
 * the portal. The keyboard path is the toolbar's Table menu, which lists the same
 * operations, and the move chords (`TableMoveKeys`).
 */

import { useEditorState } from '@tiptap/react'
import type { Editor } from '@tiptap/react'
import { GripHorizontal, GripVertical, Plus } from 'lucide-react'
import type React from 'react'
import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'

import { toolbarPressHandlers } from '@/components/FormattingToolbar/shared'
import { TableOpsSelector } from '@/components/TableOpsSelector'
import { IconButton } from '@/components/ui/icon-button'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import {
  addTableColumnAtEnd,
  addTableRowAtEnd,
  moveTableColumnTo,
  moveTableRowTo,
  type TableCaret,
  tableCaret,
} from '@/editor/table-edit'
import { useIsTouch } from '@/hooks/useIsTouch'
import { stopRowKeys } from '@/hooks/useListKeyboardNavigation'
import { usePhoneLayout } from '@/hooks/usePhoneLayout'
import { stopContextMenu } from '@/lib/browser-menu'
import { cn } from '@/lib/utils'

type Axis = 'row' | 'column'

/** A pointer travel shorter than this is a press, which opens the menu. */
const DRAG_THRESHOLD_PX = 6

/** The caret's table element: TipTap may wrap it in a `div`. */
function tableElement(editor: Editor, at: TableCaret): HTMLTableElement | null {
  if (editor.isDestroyed) return null
  const dom = editor.view.nodeDOM(at.tablePos)
  if (dom instanceof HTMLTableElement) return dom
  return dom instanceof HTMLElement ? dom.querySelector('table') : null
}

interface Layout {
  table: DOMRect
  row: DOMRect
  cell: DOMRect
  /** The table runs right to left: its start is its right edge. */
  rtl: boolean
}

/** `box` as far as its table's scroller shows it, between `left` and `right`. */
function shown(box: DOMRect, { left, right }: DOMRect): DOMRect {
  const from = Math.min(Math.max(box.left, left), right)
  return new DOMRect(from, box.top, Math.max(Math.min(box.right, right) - from, 0), box.height)
}

function measure(editor: Editor, at: TableCaret): Layout | null {
  const table = tableElement(editor, at)
  const row = table?.rows[at.row]
  const cell = row?.cells[at.col]
  if (table == null || row === undefined || cell === undefined) return null
  const scroller = (table.parentElement as HTMLElement).getBoundingClientRect()
  return {
    table: shown(table.getBoundingClientRect(), scroller),
    row: row.getBoundingClientRect(),
    cell: shown(cell.getBoundingClientRect(), scroller),
    rtl: getComputedStyle(table).direction === 'rtl',
  }
}

interface Drop {
  index: number
  /** The line the row or column would land on, in viewport pixels. */
  line: { left: number; top: number; width: number; height: number }
}

/**
 * Where a row or column dragged to (`x`, `y`) would land: the one whose box is nearest
 * along the drag's axis. Rows stay below the header. `rtl` is the layout's.
 */
function dropAt(
  editor: Editor,
  at: TableCaret,
  axis: Axis,
  rtl: boolean,
  x: number,
  y: number,
): Drop | null {
  const table = tableElement(editor, at)
  if (table === null) return null
  const tableBox = shown(
    table.getBoundingClientRect(),
    (table.parentElement as HTMLElement).getBoundingClientRect(),
  )
  const boxes =
    axis === 'row'
      ? Array.from(table.rows, (r) => r.getBoundingClientRect())
      : Array.from(table.rows[0]?.cells ?? [], (c) => c.getBoundingClientRect())
  const first = axis === 'row' ? 1 : 0
  let index = -1
  let best = Infinity
  for (let i = first; i < boxes.length; i++) {
    const box = boxes[i] as DOMRect
    const distance =
      axis === 'row'
        ? Math.abs(y - (box.top + box.height / 2))
        : Math.abs(x - (box.left + box.width / 2))
    if (distance < best) {
      best = distance
      index = i
    }
  }
  if (index === -1) return null
  const box = boxes[index] as DOMRect
  const from = axis === 'row' ? at.row : at.col
  const after = index > from
  // After is further left in a right-to-left table.
  const edge = after !== rtl ? box.right : box.left
  return {
    index,
    line:
      axis === 'row'
        ? {
            left: tableBox.left,
            top: after ? box.bottom : box.top,
            width: tableBox.width,
            height: 0,
          }
        : {
            left: Math.min(Math.max(edge, tableBox.left), tableBox.right),
            top: tableBox.top,
            width: 0,
            height: tableBox.height,
          },
  }
}

/**
 * Each control hangs off a point on the table's edge, on the side away from the cells. The
 * padding is the gap to that edge; on touch it holds the target's overhang (`touch-hit-area`).
 * A tablet's column handle reaches over the line above the table: the cells are what is edited.
 */
const PLACED = 'fixed z-40 p-0.5 coarse:p-1'
const OUTSIDE = {
  left: '-translate-x-full -translate-y-1/2',
  right: '-translate-y-1/2',
  top: '-translate-x-1/2 -translate-y-full',
  bottom: '-translate-x-1/2',
}

/** Thin across the edge it lies on, so it covers little of the text beside the table. */
const THIN = {
  left: 'w-3.5',
  right: 'w-3.5',
  top: 'h-3.5',
  bottom: 'h-3.5',
}
const ICON = 'size-3 coarse:size-5'

type Side = keyof typeof OUTSIDE

/** Stops a portal's events at the portal, before the block row they would reach. */
const stop = (e: React.SyntheticEvent) => e.stopPropagation()
const STOPPED = {
  onPointerDown: stop,
  onMouseDown: stop,
  onTouchStart: stop,
  onTouchMove: stop,
  onTouchEnd: stop,
  onContextMenu: stopContextMenu,
  onKeyDown: stopRowKeys,
  onClick: stop,
}

export function TableHandles({ editor }: { editor: Editor }): React.ReactElement | null {
  const { t } = useTranslation()
  const isTouch = useIsTouch()
  const isPhone = usePhoneLayout()
  const at = useEditorState({
    editor,
    selector: (ctx) =>
      ctx.editor.isEditable && ctx.editor.isFocused ? tableCaret(ctx.editor.state) : null,
  })
  const [layout, setLayout] = useState<Layout | null>(null)
  // The cell the menu was opened on: the caret leaving it closes the menu.
  const [menu, setMenu] = useState<{ axis: Axis; row: number; col: number } | null>(null)
  if (menu !== null && (menu.row !== at?.row || menu.col !== at.col)) setMenu(null)
  const [drop, setDrop] = useState<Drop | null>(null)
  const press = useRef<{ axis: Axis; x: number; y: number; dragging: boolean } | null>(null)

  useLayoutEffect(() => {
    if (at === null) return
    const update = () => setLayout(measure(editor, at))
    update()
    editor.on('update', update)
    // Escape puts down what is dragged, and nothing else hears it.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || press.current === null) return
      e.preventDefault()
      e.stopImmediatePropagation()
      press.current = null
      setDrop(null)
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('scroll', update, true)
    window.addEventListener('resize', update)
    return () => {
      editor.off('update', update)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('scroll', update, true)
      window.removeEventListener('resize', update)
    }
  }, [editor, at])

  if (at === null || layout === null || (isTouch && isPhone)) return null

  const openAxis = menu !== null && menu.row === at.row && menu.col === at.col ? menu.axis : null
  const toggle = (axis: Axis) =>
    setMenu(openAxis === axis ? null : { axis, row: at.row, col: at.col })
  const move = (axis: Axis, to: number) =>
    axis === 'row' ? moveTableRowTo(editor, to) : moveTableColumnTo(editor, to)

  const handleEvents = (axis: Axis): Partial<React.ComponentProps<'button'>> => ({
    onPointerDown: (e) => {
      if (e.button !== 0) return
      e.preventDefault()
      e.currentTarget.setPointerCapture(e.pointerId)
      press.current = { axis, x: e.clientX, y: e.clientY, dragging: false }
    },
    onPointerMove: (e) => {
      const p = press.current
      if (p === null) return
      if (!p.dragging && Math.hypot(e.clientX - p.x, e.clientY - p.y) < DRAG_THRESHOLD_PX) return
      p.dragging = true
      // The header row never moves (`moveTableRowTo`), so it shows nowhere to land.
      setDrop(
        axis === 'row' && at.row === 0
          ? null
          : dropAt(editor, at, axis, layout.rtl, e.clientX, e.clientY),
      )
    },
    onPointerUp: (e) => {
      const p = press.current
      press.current = null
      setDrop(null)
      if (p === null) return
      if (!p.dragging) {
        toggle(axis)
        return
      }
      const target = dropAt(editor, at, axis, layout.rtl, e.clientX, e.clientY)
      if (target !== null) move(axis, target.index)
    },
    onPointerCancel: () => {
      press.current = null
      setDrop(null)
    },
    // Enter or Space on a focused handle.
    onClick: (e) => {
      if (e.detail === 0) toggle(axis)
    },
  })

  const handle = (axis: Axis, side: Side, style: React.CSSProperties) => {
    const label = t(axis === 'row' ? 'toolbar.tableRowActions' : 'toolbar.tableColumnActions')
    const open = openAxis === axis
    return (
      <Popover open={open} onOpenChange={(next) => next || setMenu(null)}>
        <PopoverAnchor className={cn(PLACED, OUTSIDE[side])} style={style}>
          <IconButton
            variant="outline"
            size="icon-xs"
            className={cn('touch-none bg-background', THIN[side])}
            tooltip={t(
              axis === 'row' ? 'toolbar.tableRowHandleTip' : 'toolbar.tableColumnHandleTip',
            )}
            ariaLabel={label}
            aria-haspopup="menu"
            aria-expanded={open}
            data-testid={`table-${axis}-handle`}
            data-table-handle
            {...handleEvents(axis)}
          >
            {axis === 'row' ? (
              <GripVertical className={ICON} />
            ) : (
              <GripHorizontal className={ICON} />
            )}
          </IconButton>
        </PopoverAnchor>
        <PopoverContent
          align="start"
          className="w-auto p-1"
          aria-label={label}
          data-editor-portal
          // The operations act on the caret's cell: focus stays in the text.
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
          // The text has the focus: past the menu, its Escape would close the block too.
          onEscapeKeyDown={(e) => e.stopPropagation()}
          // A press on a handle is the handle's: it toggles this menu or opens the other.
          onInteractOutside={(e) => {
            if (e.target instanceof Element && e.target.closest('[data-table-handle]')) {
              e.preventDefault()
            }
          }}
        >
          <TableOpsSelector editor={editor} scope={axis} onClose={() => setMenu(null)} />
        </PopoverContent>
      </Popover>
    )
  }

  const { table, row, cell, rtl } = layout
  const start = rtl ? 'right' : 'left'
  const end = rtl ? 'left' : 'right'
  const addButton = (kind: Axis, side: Side, style: React.CSSProperties) => (
    <div className={cn(PLACED, OUTSIDE[side])} style={style}>
      <IconButton
        variant="outline"
        size="icon-xs"
        className={cn('bg-background', THIN[side])}
        tooltip={t(kind === 'row' ? 'toolbar.tableAddRow' : 'toolbar.tableAddColumn')}
        ariaLabel={t(kind === 'row' ? 'toolbar.tableAddRow' : 'toolbar.tableAddColumn')}
        data-testid={`table-add-${kind}`}
        {...toolbarPressHandlers(() =>
          kind === 'row' ? addTableRowAtEnd(editor) : addTableColumnAtEnd(editor),
        )}
      >
        <Plus className={ICON} />
      </IconButton>
    </div>
  )

  return createPortal(
    <div data-editor-portal data-testid="table-handles" {...STOPPED}>
      {handle('row', start, { left: table[start], top: row.top + row.height / 2 })}
      {handle('column', 'top', { left: cell.left + cell.width / 2, top: table.top })}
      {addButton('row', 'bottom', { left: table.left + table.width / 2, top: table.bottom })}
      {addButton('column', end, { left: table[end], top: table.top + table.height / 2 })}
      {drop !== null && (
        <div
          aria-hidden
          data-testid="table-drop-line"
          className="pointer-events-none fixed z-40 border-2 border-(--accent-blue)"
          style={drop.line}
        />
      )}
    </div>,
    document.body,
  )
}
