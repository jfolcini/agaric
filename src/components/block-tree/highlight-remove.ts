/**
 * Removing text highlighted over blocks, as a text editor does: the highlighted
 * words go, and the first and the last block join into one line, which is the
 * first block. Ends that cannot make one line (two pages, a code block, a table,
 * a file attached to the last, a text over the length cap) keep what is left of each. A block wholly inside
 * goes to the Trash. What was under it and is not highlighted stays: a fold hid
 * it, or it follows the highlight.
 */

import type { Node as PMNode, ResolvedPos, Schema } from '@tiptap/pm/model'
import type { StoreApi } from 'zustand'

import { deleteBlocks } from '@/components/block-tree/copy-blocks'
import { type highlightedBlocks, highlightedParts } from '@/components/block-tree/highlight-copy'
import { notifyUnknownNodeTypeToast } from '@/editor/markdown-serialize-toast'
import { serialize } from '@/editor/markdown-serializer'
import type { DocNode } from '@/editor/types'
import { MAX_CAPTURE_TEXT_BYTES } from '@/hooks/useDeepLinkRouter'
import { attachmentRef, inlineImageIds } from '@/lib/attachment-ref'
import { computeSelectionRoots, type FlatBlock } from '@/lib/tree-utils'
import { forEachPageStore, type PageBlockState } from '@/stores/page-blocks'
import { deleteRemovedPictures } from '@/stores/removed-pictures'
import { holdUndoWhile } from '@/stores/undo-holds'

type HighlightedPart = ReturnType<typeof highlightedParts>[number]

const markdown = (doc: PMNode): string =>
  serialize(doc.toJSON() as DocNode, notifyUnknownNodeTypeToast)

/** Whether `doc` holds nothing: no text, chip or picture. */
function isBlank(doc: PMNode): boolean {
  let blank = true
  doc.descendants((node) => {
    blank &&= !node.isAtom
  })
  return blank
}

/** What the text at `pos` is in, outermost first; null where it cannot join another's: code, a table. */
function around(pos: ResolvedPos): string | null {
  const types = Array.from({ length: pos.depth }, (_, depth) => pos.node(depth).type)
  const { type } = pos.parent
  if (!type.isTextblock || type.spec.code || types.some((t) => t.spec['tableRole'])) return null
  return types.map((t) => t.name).join()
}

/** The one text that is left of `first` and `last`; null where they do not join. */
async function joinedText(first: HighlightedPart, last: HighlightedPart): Promise<string | null> {
  if (first.cutInto || last.cutInto) return null
  if (first === last) {
    const { Transform } = await import('@tiptap/pm/transform')
    return markdown(new Transform(first.doc).delete(first.from, first.to).doc)
  }
  // It would go to the Trash with its block.
  if (last.attachedAfter) return null
  const inFirst = around(first.doc.resolve(first.from))
  if (inFirst === null || inFirst !== around(last.doc.resolve(last.to))) return null
  const rest = last.doc.slice(last.to, last.doc.content.size)
  const text = markdown(first.doc.replace(first.from, first.doc.content.size, rest))
  return new TextEncoder().encode(text).length > MAX_CAPTURE_TEXT_BYTES ? null : text
}

/**
 * The moves that keep `state`'s blocks whose parent is in `gone`: under `first`, the page's first
 * highlighted block, or the nearest block above it that stays and is not deeper than the parent
 * was. The last move comes first, so each lands before those made already.
 */
function movesOut(state: PageBlockState, first: FlatBlock, gone: ReadonlySet<string>) {
  const { blocks, blocksById } = state
  const parents = blocks.filter((b) => gone.has(b.id))
  const moves = parents.flatMap((parent) => {
    const kept = blocks.filter((b) => b.parent_id === parent.id && !gone.has(b.id))
    if (kept[0] === undefined) return []
    let to: FlatBlock | undefined = first
    let newParentId: string | null = first.id
    while (to !== undefined && (gone.has(to.id) || to.depth > parent.depth)) {
      newParentId = to.parent_id
      to = blocksById.get(newParentId ?? '')
    }
    const at = blocks.indexOf(kept[0])
    const index = blocks.slice(0, at).filter((b) => b.parent_id === newParentId).length
    return [{ at, ids: kept.map((b) => b.id), newParentId, index }]
  })
  return moves.toSorted((a, b) => b.at - a.at)
}

/**
 * Remove `blocks`' highlighted words in one undo step. Once the new text shows, `putCaret` gets the
 * end on the first page that has some, and where the highlight was in it, or the blocks that go, to
 * put the caret beside. Keys pressed while blocks still move out are lost: only then is there a text
 * to type in. Resolves false when the new text could not be saved.
 */
export async function removeHighlight(
  blocks: ReturnType<typeof highlightedBlocks>,
  schema: Schema,
  putCaret: (at: { id: string; content: string; pos: number } | ReadonlySet<string>) => void,
): Promise<boolean> {
  const parts = highlightedParts(blocks, schema)
  const [first] = parts
  const last = parts.at(-1)
  if (first === undefined || last === undefined) return true
  const pages: { pageId: string; store: StoreApi<PageBlockState>; top: FlatBlock }[] = []
  forEachPageStore((pageId, store) => {
    const top = parts.find(({ block }) => store.getState().blocksById.has(block.id))?.block
    if (top === first.block) pages.unshift({ pageId, store, top })
    else if (top !== undefined) pages.push({ pageId, store, top })
  })
  const joined = pages.length === 1 ? await joinedText(first, last) : null
  // The new text of each end that stays, null where it stays as it is.
  const ends = new Map<HighlightedPart, string | null>()
  const trim = (end: HighlightedPart, rest: PMNode) => {
    if (end.cutInto) ends.set(end, null)
    else if (end.attachedAfter || !isBlank(rest)) ends.set(end, markdown(rest))
  }
  if (joined === null) {
    trim(first, first.doc.cut(0, first.from))
    trim(last, last.doc.cut(last.to))
  } else ends.set(first, joined)
  const gone = new Set(parts.filter((part) => !ends.has(part)).map((part) => part.block.id))
  getSelection()?.removeAllRanges()

  const save = async ({ block }: HighlightedPart, text: string | null): Promise<boolean> => {
    const state = pages.map((page) => page.store.getState()).find((s) => s.blocksById.has(block.id))
    if (state === undefined || text === null) return true
    const baseText = block.content ?? ''
    if (gone.has(last.block.id) && joined !== null)
      return state.mergeInto(last.block.id, block.id, text, { baseText })
    const undoGroup = `highlight:${performance.now()}`
    return state.edit(block.id, text, { undoGroup, baseText, revertOnFailure: true })
  }
  let saved = false
  const write = async () => {
    for (const { store, top } of pages) {
      for (const { ids, newParentId, index } of movesOut(store.getState(), top, gone)) {
        if (!(await store.getState().moveBlocks(ids, newParentId, index))) return
      }
    }
    const saves = [...ends].map(([part, text]) => save(part, text))
    const onFirstPage = pages[0]?.store.getState().blocksById
    const left = [...ends].find(
      (end): end is [HighlightedPart, string] =>
        end[1] !== null && onFirstPage?.has(end[0].block.id) === true,
    )
    if (left !== undefined) putCaret({ id: left[0].block.id, content: left[1], pos: left[0].from })
    else if (gone.size > 0) putCaret(gone)
    saved = !(await Promise.all(saves)).includes(false)
    const between = pages.map(({ store }) => {
      const state = store.getState()
      return { state, roots: computeSelectionRoots(state.blocks, gone) }
    })
    if (!saved) return
    await deleteBlocks(between)
    for (const { pageId, store } of pages) {
      for (const [{ block, doc }, text] of ends) {
        if (text === null || !store.getState().blocksById.has(block.id)) continue
        const removed = inlineImageIds(doc.toJSON()).filter(
          (id) => !text.includes(attachmentRef(id)),
        )
        await deleteRemovedPictures(pageId, block.id, removed)
      }
    }
  }
  const [page, ...others] = pages.map(({ pageId }) => pageId)
  await holdUndoWhile(page ?? null, write, others)
  return saved
}
