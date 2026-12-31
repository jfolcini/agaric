/**
 * Page mode's id rules: the source buffer's (`token-ids.ts`), for
 * blocks rather than lines. A block's first token is the first character of
 * its first textblock or, empty, that textblock's end; its last, the last
 * character of its last textblock, or its last leaf.
 *
 * A paste keeps the ids of this page's blocks, never another page's, so a cut
 * and paste is a move and a copy beside its original is a new block. Pasted
 * from outside, paragraphs (and any other blocks) become as many blocks at the
 * depth of the block pasted into, except inside a list or a table in a block's
 * content, where they stay that list's or table's.
 *
 * A block left without an id gets a fresh one at once: it exists only in the
 * document until it holds something (`page-save.ts`). Depth is kept a tree:
 * the first block at 0, each other at most one deeper than the block before.
 * A transaction marked `REMOTE_PATCH` brings in the backend's own ids
 * (`remote-patch.ts`), which these rules leave as they are. An undo or a redo
 * puts back the ids its history recorded (`restoredIds`).
 */

import { Extension } from '@tiptap/core'
import { isHistoryTransaction } from '@tiptap/pm/history'
import { Fragment, type Node as PMNode, type NodeType, Slice } from '@tiptap/pm/model'
import {
  type EditorState,
  Plugin,
  PluginKey,
  TextSelection,
  type Transaction,
} from '@tiptap/pm/state'
import { Mapping } from '@tiptap/pm/transform'

import {
  depthOf,
  firstTokenPos,
  insideListOrTable,
  lastTokenPos,
  PAGE_BLOCK,
  REMOTE_PATCH,
} from '@/editor/page-mode/page-document'
import {
  blockIdOf,
  dragAway,
  goneAt,
  holdsId,
  idsAfter,
  pasteKeepingIds,
  takesIds,
  type Tokens,
  withPageIds,
} from '@/editor/token-ids'
import { newBlockId } from '@/lib/block-id'

export const pageBlockIdsKey = new PluginKey('pageBlockIds')

export const PAGE_BLOCK_TOKENS: Tokens = { first: firstTokenPos, last: lastTokenPos }

/** Whether `fragment` holds blocks: only ever at its top, as the schema has them only in the document. */
function holdsPageBlock(fragment: Fragment, type: NodeType): boolean {
  let found = false
  fragment.forEach((node) => {
    found ||= node.type === type
  })
  return found
}

/**
 * Whether `tr` can change which block holds which id, or a block's depth: a
 * step outside a single block's content, or one that brings blocks in or sets
 * a block's attributes. Typing inside a block cannot, and is the common case.
 */
export function changesBlocks(tr: Transaction, type: NodeType): boolean {
  return tr.steps.some((step, i) => {
    const doc = tr.docs[i] as PMNode
    // Duck-typed: ProseMirror can be loaded twice, so no `instanceof` (AGENTS.md).
    // `from` and `to` come with any `slice`.
    const { pos, attr, from, to, slice } = step as unknown as Partial<{
      pos: number
      attr: string
      slice: Slice
    }> & { from: number; to: number }
    // A node's attribute: a block's is one at the top of the document.
    if (attr !== undefined && pos !== undefined) return doc.resolve(pos).depth === 0
    if (slice === undefined) return false
    return (
      doc.resolve(from).index(0) !== doc.resolve(to).index(0) || holdsPageBlock(slice.content, type)
    )
  })
}

/**
 * `slice` from outside the page as blocks: each of its top-level blocks in a
 * block of its own at `depth`, so a paste of paragraphs splits the block it
 * lands in as Enter does, and one paragraph joins the text at the cursor.
 */
function asBlocks(slice: Slice, type: NodeType, depth: number): Slice {
  const nodes: PMNode[] = []
  slice.content.forEach((node) => {
    nodes.push(type.create({ blockId: null, depth }, node))
  })
  return new Slice(Fragment.from(nodes), slice.openStart + 1, slice.openEnd + 1)
}

/**
 * Pasted over whole blocks (select all), with no block's content to fit into,
 * the clipboard parser wraps all it brings in one block of its own, with no id:
 * that block's content.
 */
function parserWrapped(slice: Slice, type: NodeType): Slice | null {
  const only = slice.content.childCount === 1 ? slice.content.firstChild : null
  if (only?.type !== type || blockIdOf(only) !== null) return null
  return new Slice(only.content, 0, 0)
}

/** What a paste or a drop brings in: this page's blocks, or anything else as blocks of its own. */
function incoming(
  slice: Slice,
  state: EditorState,
  type: NodeType,
  known: ReadonlySet<string | null>,
) {
  const { $from } = state.selection
  const wrapped = $from.depth === 0 ? parserWrapped(slice, type) : null
  if (wrapped !== null) return asBlocks(wrapped, type, 0)
  if (holdsPageBlock(slice.content, type)) return withPageIds(slice, known)
  if ($from.depth === 0 || insideListOrTable($from) || !type.validContent(slice.content))
    return slice
  return asBlocks(slice, type, depthOf($from.node(1)))
}

/**
 * The ids after an undo or a redo: each block keeps the id its steps put back,
 * unless another block holds it too. History knows which text held which id;
 * the rules (`ids`) follow first tokens, and a peer's text patched in since,
 * outside history, can start a block with a token history never moved. Any
 * other block takes its id by the rules, unless a block kept that id. Text never
 * goes under one of `blank`, the ids minted for a block left empty: it is a peer's,
 * patched in since, and stays under the id its block `had` before the undo, unless
 * the undo gave that to another block. A later undo may bring that id's own text back
 * in a block beside it: `lent` holds which id the peer's text then goes under.
 */
function restoredIds(
  doc: PMNode,
  ids: ReadonlyArray<string | null>,
  had: ReadonlyMap<number, string | null>,
  blank: ReadonlySet<string | null>,
  lent: Map<string | null, string | null>,
): Array<string | null> {
  const put = doc.children.map(blockIdOf)
  const held = put.map((id, i) => {
    const before = had.get(i) ?? null
    if (blank.has(id) && hasContent(doc.child(i)) && !put.includes(before)) {
      lent.set(before, id)
      return before
    }
    const back = before === id ? lent.get(before) : undefined
    return back !== undefined && put.indexOf(id) !== put.lastIndexOf(id) ? back : id
  })
  const sole = (id: string | null): id is string =>
    id !== null && held.indexOf(id) === held.lastIndexOf(id)
  const kept = new Set<string | null>(held.filter(sole))
  return held.map((id, i) => {
    if (sole(id)) return id
    const rule = ids[i] ?? null
    return kept.has(rule) ? null : rule
  })
}

/** The id each block of `after` had in `before`, by index, whatever became of its text. */
function idsBefore(
  transactions: readonly Transaction[],
  before: PMNode,
  after: PMNode,
): Map<number, string | null> {
  const mapping = new Mapping()
  for (const tr of transactions) mapping.appendMapping(tr.mapping)
  const ids = new Map<number, string | null>()
  before.forEach((node, offset) => {
    if (!goneAt(mapping, offset))
      ids.set(after.resolve(mapping.map(offset, 1)).index(0), blockIdOf(node))
  })
  return ids
}

/** Whether `node` is anything but a single empty textblock. */
function hasContent(node: PMNode): boolean {
  return node.content.size > 2
}

interface PageBlockIdsOptions {
  /** Mints a new block's id; a test passes a deterministic one. */
  mintId: () => string
}

export const PageBlockIds = Extension.create<PageBlockIdsOptions>({
  name: 'pageBlockIds',
  addOptions() {
    return { mintId: newBlockId }
  },
  addProseMirrorPlugins() {
    const { mintId } = this.options
    const type = this.editor.schema.nodes[PAGE_BLOCK] as NodeType
    // Every id the document has held: the page's own, which a paste may bring back.
    // A block with no id adds `null`, which a pasted block with none keeps as it is anyway.
    const known = new Set<string | null>()
    // The ids minted here for a block that has had nothing in it since.
    const blank = new Set<string | null>()
    // By the id a peer's text kept in an undo, the one the undo had put back (`restoredIds`).
    const lent = new Map<string | null, string | null>()
    return [
      new Plugin({
        key: pageBlockIdsKey,
        view(view) {
          view.state.doc.forEach((node) => known.add(blockIdOf(node)))
          return {}
        },
        appendTransaction(transactions, oldState, newState) {
          if (!transactions.some((tr) => tr.docChanged)) return null
          // Before each change, typing too: a block typed in and cleared has held text.
          oldState.doc.forEach((node) => {
            if (hasContent(node)) blank.delete(blockIdOf(node))
          })
          const remote = transactions.some((tr) => tr.getMeta(REMOTE_PATCH) === true)
          const structural = transactions.some((tr) => tr.docChanged && changesBlocks(tr, type))
          if (!remote && !structural && !takesIds(transactions)) return null
          for (const id of lent.keys()) if (!holdsId(oldState.doc, id)) lent.delete(id)
          const rules = remote
            ? null
            : idsAfter(transactions, oldState.doc, newState.doc, PAGE_BLOCK_TOKENS)
          const ids =
            rules !== null && transactions.some(isHistoryTransaction)
              ? restoredIds(
                  newState.doc,
                  rules,
                  idsBefore(transactions, oldState.doc, newState.doc),
                  blank,
                  lent,
                )
              : rules
          const tr = newState.tr
          let previousDepth = -1
          newState.doc.forEach((node, offset, i) => {
            const kept = ids === null ? blockIdOf(node) : ids[i]
            const id = kept ?? mintId()
            if (id !== kept) blank.add(id)
            known.add(id)
            if (blockIdOf(node) !== id) tr.setNodeAttribute(offset, 'blockId', id)
            const depth = Math.max(0, Math.min(depthOf(node), previousDepth + 1))
            if (depthOf(node) !== depth) tr.setNodeAttribute(offset, 'depth', depth)
            previousDepth = depth
          })
          return tr.docChanged ? tr : null
        },
        props: {
          transformPasted: (slice, view) => incoming(slice, view.state, type, known),
          // A paste of this page's blocks where a block starts is a move (`pasteKeepingIds`).
          handlePaste(view, _event, slice) {
            if (!holdsPageBlock(slice.content, type)) return false
            // In a block's content, whether where it starts or not: the rules put back
            // the id of a block whose start stays first.
            const inBlock = view.state.selection.$from.depth === 2
            const tr = pasteKeepingIds(view.state.tr, slice, inBlock)
            view.dispatch(tr.setMeta('paste', true).setMeta('uiEvent', 'paste'))
            return true
          },
          // Text dragged onto an empty line moves its block, as cut and pasted there. Any other
          // drop is ProseMirror's.
          handleDrop(view, event, slice, moved) {
            const at = view.posAtCoords({ left: event.clientX, top: event.clientY })
            if (!moved || at === null || !holdsPageBlock(slice.content, type)) return false
            const { doc, tr } = view.state
            const $at = doc.resolve(at.pos)
            if ($at.depth !== 2 || $at.parent.content.size > 0) return false
            dragAway(tr, PAGE_BLOCK_TOKENS)
            tr.setSelection(TextSelection.create(tr.doc, tr.mapping.map(at.pos)))
            view.focus()
            view.dispatch(pasteKeepingIds(tr, slice, true).setMeta('uiEvent', 'drop'))
            return true
          },
        },
      }),
    ]
  },
})
