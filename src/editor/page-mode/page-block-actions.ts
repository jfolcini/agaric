/**
 * What page mode's block menu does to the document: each structural
 * row of block mode's menu, as a command on the blocks it names by id, not on
 * the selection; what a drop of a block's grip does (`page-drag.ts`); and
 * block mode's chords for the Move and Duplicate rows (`PageBlockKeys`). The
 * document owns structure, so these edit it and the save writes the result, as
 * it writes a key's.
 */

import { Extension } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { type Command, type EditorState, Plugin, TextSelection } from '@tiptap/pm/state'

import {
  carriedEnd,
  hiddenBlocks,
  moveStep,
  unfoldLanded,
  withSections,
} from '@/editor/page-mode/page-collapse'
import {
  blockIndex,
  depthOf,
  firstTokenPos,
  restoreSelection,
  selectionEnds,
  startOf,
} from '@/editor/page-mode/page-document'
import {
  applyRows,
  joinBackward,
  pickerOpen,
  selectedRoots,
  treeRows,
} from '@/editor/page-mode/page-keys'
import { blockIdOf } from '@/editor/token-ids'
import { announce } from '@/lib/announcer'
import { t } from '@/lib/i18n'
import { matchesShortcutBinding } from '@/lib/keyboard-config'
import type { TreeItem } from '@/lib/tree-utils'

/** The index one past the last block under the block at `index`. */
function subtreeEnd(rows: readonly TreeItem[], index: number): number {
  const depth = (rows[index] as TreeItem).depth
  let end = index + 1
  while (end < rows.length && (rows[end] as TreeItem).depth > depth) end += 1
  return end
}

/** `range` one level out, its first block under `parentId`. */
function shallower(range: readonly TreeItem[], parentId: string | null): TreeItem[] {
  return range.map((row, i) => ({
    ...row,
    depth: row.depth - 1,
    parent_id: i === 0 ? parentId : row.parent_id,
  }))
}

/**
 * The page as block mode's `moveUp` or `moveDown` leaves it: the block at
 * `index` and what it carries (to `end`, `moveStep`) go before the block at
 * `to`, and with no sibling that way a first or last child leaves its parent for
 * the place before or after it. Null where the block stays.
 */
function movedRows(
  rows: readonly TreeItem[],
  index: number,
  direction: -1 | 1,
  { end, to }: { end: number; to: number | null },
): TreeItem[] | null {
  const block = rows[index] as TreeItem
  const range = rows.slice(index, end)
  const rest = [...rows.slice(0, index), ...rows.slice(end)]
  if (to === null) {
    const parent = rows.find((row) => row.id === block.parent_id)
    if (parent === undefined) return null
    const out = shallower(range, parent.parent_id)
    if (direction > 0) return [...rows.slice(0, index), ...out, ...rows.slice(end)]
    const at = rest.findIndex((row) => row.id === parent.id)
    return [...rest.slice(0, at), ...out, ...rest.slice(at)]
  }
  const at = to < index ? to : to - range.length
  return [...rest.slice(0, at), ...range, ...rest.slice(at)]
}

/**
 * Move each of `ids` one place up or down, the first first going up, the last
 * first going down; a block a collapsed heading among them carries moves with it.
 */
export const moveBlocks =
  (ids: readonly string[], direction: -1 | 1): Command =>
  (state, dispatch) => {
    const tr = state.tr
    const ends = selectionEnds(state.doc, state.selection)
    const carried = new Set<string>()
    for (const id of ids) {
      const index = blockIndex(state.doc, id)
      if (index === null) continue
      const end = carriedEnd(state, index)
      for (let i = index + 1; i < end; i += 1) carried.add(blockIdOf(state.doc.child(i)) ?? '')
    }
    let moved = false
    for (const id of direction < 0 ? ids : ids.toReversed()) {
      const index = carried.has(id) ? null : blockIndex(tr.doc, id)
      if (index === null) continue
      const step = moveStep(state, tr.doc, index, direction)
      const rows = movedRows(treeRows(tr.doc), index, direction, step)
      if (rows === null) continue
      applyRows(tr, rows)
      moved = true
    }
    if (dispatch) {
      announce(
        t(
          moved
            ? direction < 0
              ? 'announce.blockMovedUp'
              : 'announce.blockMovedDown'
            : 'announce.moveFailed',
        ),
      )
      if (moved) dispatch(unfoldLanded(state, restoreSelection(tr, ends).scrollIntoView()))
    }
    return true
  }

/**
 * The blocks a drag carries, from index `from` to before `end`; `roots` are those under no other
 * of them, `depth` is that of the root the pressed block is or is under, and `several` says that
 * they are the blocks selected.
 */
export interface DraggedRun {
  from: number
  end: number
  roots: ReadonlySet<string>
  depth: number
  several: boolean
}

/**
 * What a drag of the block at `index` carries: the block and what that carries (`carriedEnd`: the
 * blocks under it, a collapsed heading's section), or, where it is one of several blocks selected,
 * what they all do.
 */
export function draggedRun(state: EditorState, index: number): DraggedRun {
  const id = blockIdOf(state.doc.child(index)) as string
  const selected = selectedBlockIds(state)
  const several = selected.length > 1 && selected.includes(id)
  const roots = several ? selectedRoots(state, treeRows(state.doc)) : [id]
  const at = (root: string | undefined) => blockIndex(state.doc, root as string) as number
  const pressed = roots.findLast((root) => at(root) <= index)
  return {
    from: at(roots[0]),
    end: carriedEnd(state, at(roots.at(-1))),
    roots: new Set(roots),
    depth: depthOf(state.doc.child(at(pressed))),
    several,
  }
}

/** `rows` with each of `roots` at `depth`, and the blocks under one as deep against it as they were. */
function rerooted(
  rows: readonly TreeItem[],
  roots: ReadonlySet<string>,
  depth: number,
): TreeItem[] {
  let shift = 0
  return rows.map((row) => {
    if (roots.has(row.id)) shift = depth - row.depth
    return { ...row, depth: row.depth + shift }
  })
}

/**
 * The page with a drag's blocks moved to `slot`, the index of the block they then go before
 * (the page's length for its end), its top blocks at `depth`. A slot among them, or just past
 * them, is where they are. Null where the pressed block neither moves nor changes its depth.
 */
function droppedRows(
  rows: readonly TreeItem[],
  { from, end, roots, depth: was }: DraggedRun,
  slot: number,
  depth: number,
): TreeItem[] | null {
  const at = slot > from && slot <= end ? from : slot
  if (at === from && depth === was) return null
  const moved = rerooted(rows.slice(from, end), roots, depth)
  const rest = [...rows.slice(0, from), ...rows.slice(end)]
  const into = at <= from ? at : at - moved.length
  return [...rest.slice(0, into), ...moved, ...rest.slice(into)]
}

/**
 * Move block `id` with what its drag carries (`draggedRun`) to `slot` at `depth`
 * (`droppedRows`), and the caret to its start, as block mode's drop focuses the
 * block dragged; several blocks stay selected.
 */
export const dropBlock =
  (id: string, slot: number, depth: number): Command =>
  (state, dispatch) => {
    const from = blockIndex(state.doc, id)
    if (from === null) return false
    const run = draggedRun(state, from)
    const rows = droppedRows(treeRows(state.doc), run, slot, depth)
    if (rows === null) return false
    if (dispatch) {
      const tr = state.tr
      const ends = selectionEnds(state.doc, state.selection)
      applyRows(tr, rows)
      if (run.several) {
        dispatch(unfoldLanded(state, restoreSelection(tr, ends).scrollIntoView()))
        return true
      }
      const at = startOf(
        tr.doc,
        rows.findIndex((row) => row.id === id),
      )
      const start = firstTokenPos(tr.doc.nodeAt(at) as PMNode, at)
      tr.setSelection(TextSelection.near(tr.doc.resolve(start))).scrollIntoView()
      dispatch(unfoldLanded(state, tr))
    }
    return true
  }

/** The `[start, end)` positions of the block `id` and the blocks under it, or null. */
function subtreeRange(doc: PMNode, id: string): { start: number; end: number } | null {
  const rows = treeRows(doc)
  const index = rows.findIndex((row) => row.id === id)
  if (index === -1) return null
  return { start: startOf(doc, index), end: startOf(doc, subtreeEnd(rows, index)) }
}

/**
 * A copy of each block of `ids` with the blocks under it, in one run right after the last one's,
 * at its depth, each with no id yet.
 */
export const duplicateBlocks =
  (ids: readonly string[]): Command =>
  (state, dispatch) => {
    const last = subtreeRange(state.doc, ids.at(-1) ?? '')
    if (last === null) return false
    const depth = depthOf(state.doc.nodeAt(last.start) as PMNode)
    const copies: PMNode[] = []
    for (const id of ids) {
      const range = subtreeRange(state.doc, id)
      if (range === null) continue
      const { content } = state.doc.slice(range.start, range.end)
      const shift = depth - depthOf(content.child(0))
      content.forEach((node) => {
        const attrs = { ...node.attrs, blockId: null, depth: depthOf(node) + shift }
        copies.push(node.type.create(attrs, node.content))
      })
    }
    dispatch?.(state.tr.insert(last.end, copies).scrollIntoView())
    return true
  }

/** Delete each of `ids` with the blocks under it; a block already gone with its parent is skipped. */
export const deleteBlocks =
  (ids: readonly string[]): Command =>
  (state, dispatch) => {
    const tr = state.tr
    let deleted = false
    for (const id of withSections(state, ids)) {
      const range = subtreeRange(tr.doc, id)
      if (range === null) continue
      tr.delete(range.start, range.end)
      deleted = true
    }
    if (!deleted) return false
    dispatch?.(tr.scrollIntoView())
    return true
  }

/** How many blocks `deleteBlocks(ids)` takes. */
export function countDeleted(state: EditorState, ids: readonly string[]): number {
  const rows = treeRows(state.doc)
  const gone = new Set<number>()
  for (const id of withSections(state, ids)) {
    const index = rows.findIndex((row) => row.id === id)
    if (index === -1) continue
    for (let i = index; i < subtreeEnd(rows, index); i += 1) gone.add(i)
  }
  return gone.size
}

/** The state with the cursor at the start of block `id`, or null. */
function atStartOf(state: EditorState, id: string): EditorState | null {
  let at = -1
  state.doc.forEach((node, pos) => {
    if (at === -1 && blockIdOf(node) === id) at = pos
  })
  const node = at === -1 ? null : state.doc.nodeAt(at)
  if (node === null) return null
  const pos = firstTokenPos(node, at)
  return state.apply(state.tr.setSelection(TextSelection.create(state.doc, pos)))
}

/** Whether `mergeBlock` would join the block `id` to the one before it. */
export function canMerge(state: EditorState, id: string): boolean {
  const there = atStartOf(state, id)
  if (there === null) return false
  let joins = false
  joinBackward(there, (tr) => {
    joins = tr.docChanged
  })
  return joins
}

/** Backspace at the start of the block `id`: its text joins the block before, which keeps its id. */
export const mergeBlock =
  (id: string): Command =>
  (state, dispatch, view) => {
    const there = atStartOf(state, id)
    if (there === null) return false
    return joinBackward(there, dispatch, view)
  }

/** The id of each block the selection touches, in order. */
export function selectedBlockIds({ doc, selection }: EditorState): string[] {
  const ids: string[] = []
  const last = selection.$to.index(0)
  for (let i = selection.$from.index(0); i <= last && i < doc.childCount; i += 1) {
    ids.push(blockIdOf(doc.child(i)) as string)
  }
  return ids
}

/** Those of `ids` no collapsed block hides: a task or a priority is set on what can be seen. */
export function shownOf(state: EditorState, ids: readonly string[]): string[] {
  const hidden = hiddenBlocks(state)
  return ids.filter((id) => !hidden.has(id))
}

/**
 * Block mode's move and duplicate chords: the selected blocks a place up or
 * down, and a copy of them after the last, as the block menu's rows do; after
 * Ctrl+A no copy, as no task key acts then. Here, not in `PageKeys`, which
 * these commands build on.
 */
export const PageBlockKeys = Extension.create({
  name: 'pageBlockKeys',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          handleKeyDown(view, event) {
            const { state } = view
            if (pickerOpen(state)) return false
            let command: Command | null = null
            if (matchesShortcutBinding(event, 'moveBlockUp')) {
              command = moveBlocks(selectedRoots(state, treeRows(state.doc)), -1)
            } else if (matchesShortcutBinding(event, 'moveBlockDown')) {
              command = moveBlocks(selectedRoots(state, treeRows(state.doc)), 1)
            } else if (
              matchesShortcutBinding(event, 'duplicateBlock') &&
              state.selection.$head.depth > 0
            ) {
              command = duplicateBlocks(selectedRoots(state, treeRows(state.doc)))
            }
            return command !== null && command(state, view.dispatch, view)
          },
        },
      }),
    ]
  },
})
