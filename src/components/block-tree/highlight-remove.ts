/**
 * Removing text highlighted over blocks, as a text editor does: the highlighted
 * words go, and the first and the last block join into one line, which is the
 * first block. Ends that cannot make one line (two pages, a code block, a table,
 * a file attached to the last, a text over the length cap) keep what is left of each. A block wholly inside
 * goes to the Trash. What was under it and is not highlighted stays: a fold hid
 * it, or it follows the highlight. What replaces the words goes where they began.
 */

import type { Node as PMNode, ResolvedPos, Schema } from '@tiptap/pm/model'
import type { StoreApi } from 'zustand'

import { deleteBlocks } from '@/components/block-tree/copy-blocks'
import {
  type highlightedBlocks,
  type HighlightedPart,
  highlightedParts,
} from '@/components/block-tree/highlight-copy'
import { notifyUnknownNodeTypeToast } from '@/editor/markdown-serialize-toast'
import { serialize } from '@/editor/markdown-serializer'
import type { DocNode } from '@/editor/types'
import { MAX_CAPTURE_TEXT_BYTES } from '@/hooks/useDeepLinkRouter'
import { attachmentRef, inlineImageIds } from '@/lib/attachment-ref'
import { computeSelectionRoots, type FlatBlock } from '@/lib/tree-utils'
import { forEachPageStore, type PageBlockState } from '@/stores/page-blocks'
import { deleteRemovedPictures } from '@/stores/removed-pictures'
import { holdUndoWhile, takePaste } from '@/stores/undo-holds'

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

/** `doc` with `text` at `pos`, formatted as the text there. */
async function withText(doc: PMNode, pos: number, text: string): Promise<PMNode> {
  if (text === '') return doc
  const { Transform } = await import('@tiptap/pm/transform')
  const node = doc.type.schema.text(text, doc.resolve(pos).marks())
  return new Transform(doc).insert(pos, node).doc
}

/** The one text that is left of `first` and `last`, `text` between them; null where they do not join. */
async function joinedText(
  first: HighlightedPart,
  last: HighlightedPart,
  text: string,
): Promise<string | null> {
  if (first.cutInto || last.cutInto) return null
  if (first === last) {
    const { Transform } = await import('@tiptap/pm/transform')
    const rest = new Transform(first.doc).delete(first.from, first.to).doc
    return markdown(await withText(rest, first.from, text))
  }
  // It would go to the Trash with its block.
  if (last.attachedAfter) return null
  const inFirst = around(first.doc.resolve(first.from))
  if (inFirst === null || inFirst !== around(last.doc.resolve(last.to))) return null
  const rest = last.doc.slice(last.to, last.doc.content.size)
  const both = first.doc.replace(first.from, first.doc.content.size, rest)
  const joined = markdown(await withText(both, first.from, text))
  return new TextEncoder().encode(joined).length > MAX_CAPTURE_TEXT_BYTES ? null : joined
}

/** The pages `parts` are on, the one of the first first, and the top one of each. */
function pagesOf(parts: readonly HighlightedPart[]) {
  const pages: { pageId: string; store: StoreApi<PageBlockState>; top: FlatBlock }[] = []
  forEachPageStore((pageId, store) => {
    const top = parts.find(({ block }) => store.getState().blocksById.has(block.id))?.block
    if (top === undefined) return
    if (top === parts[0]?.block) pages.unshift({ pageId, store, top })
    else pages.push({ pageId, store, top })
  })
  return pages
}

/**
 * The new text of each end of a highlight over `pages` pages that stays, null where it stays as it
 * is, and the one text the two join into, if they do. `text` replaces the words in `taker`.
 */
async function textsLeft(
  first: HighlightedPart,
  last: HighlightedPart,
  pages: number,
  text = '',
  taker: HighlightedPart | null = null,
) {
  const joined = pages === 1 ? await joinedText(first, last, text) : null
  const ends = new Map<HighlightedPart, string | null>()
  const trim = async (end: HighlightedPart, rest: PMNode) => {
    if (end.cutInto) ends.set(end, null)
    else if (end === taker) ends.set(end, markdown(await withText(rest, end.from, text)))
    else if (end.attachedAfter || !isBlank(rest)) ends.set(end, markdown(rest))
  }
  if (joined === null) {
    await trim(first, first.doc.cut(0, first.from))
    await trim(last, last.doc.cut(last.to))
  } else ends.set(first, joined)
  return { ends, joined }
}

/** The blocks that stay where `blocks`' highlight is cut: what is attached to them stays too. */
export async function blocksLeft(
  blocks: ReturnType<typeof highlightedBlocks>,
  schema: Schema,
): Promise<ReadonlySet<string>> {
  const parts = highlightedParts(blocks, schema)
  const [first] = parts
  const last = parts.at(-1)
  if (first === undefined || last === undefined) return new Set()
  const { ends } = await textsLeft(first, last, pagesOf(parts).length)
  return new Set([...ends.keys()].map(({ block }) => block.id))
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
 * put the caret beside: only once they moved out is there a text to type in. Resolves false when the new text could not be saved.
 *
 * `replacement`, a text or a paste into the editor the caret is put in, joins the same undo step.
 * Where the first page has no end with a text to take it, nothing changes.
 */
export async function removeHighlight(
  blocks: ReturnType<typeof highlightedBlocks>,
  schema: Schema,
  putCaret: (at: { id: string; content: string; pos: number } | ReadonlySet<string>) => void,
  replacement: string | (() => Promise<void>) = '',
): Promise<boolean> {
  const parts = highlightedParts(blocks, schema)
  const [first] = parts
  const last = parts.at(-1)
  if (first === undefined || last === undefined) return true
  const text = typeof replacement === 'string' ? replacement : ''
  const pages = pagesOf(parts)
  const taker = first.cutInto ? last : first
  const canTake = !taker.cutInto && pages[0]?.store.getState().blocksById.has(taker.block.id)
  if (replacement !== '' && canTake !== true) return true
  // At once: another key meanwhile must not remove it again.
  getSelection()?.removeAllRanges()
  const taking = replacement === '' ? null : taker
  const { ends, joined } = await textsLeft(first, last, pages.length, text, taking)
  const gone = new Set(parts.filter((part) => !ends.has(part)).map((part) => part.block.id))

  const save = async ({ block }: HighlightedPart, content: string | null): Promise<boolean> => {
    const state = pages.map((page) => page.store.getState()).find((s) => s.blocksById.has(block.id))
    if (state === undefined || content === null) return true
    const baseText = block.content ?? ''
    if (gone.has(last.block.id) && joined !== null)
      return state.mergeInto(last.block.id, block.id, content, { baseText })
    const undoGroup = `highlight:${performance.now()}`
    return state.edit(block.id, content, { undoGroup, baseText, revertOnFailure: true })
  }
  let saved = false
  const [page, ...others] = pages.map(({ pageId }) => pageId)
  const write = async () => {
    for (const { store, top } of pages) {
      for (const { ids, newParentId, index } of movesOut(store.getState(), top, gone)) {
        if (!(await store.getState().moveBlocks(ids, newParentId, index))) return
      }
    }
    const saves = [...ends].map(([part, content]) => save(part, content))
    const onFirstPage = pages[0]?.store.getState().blocksById
    const left = [...ends].find(
      (end): end is [HighlightedPart, string] =>
        end[1] !== null && onFirstPage?.has(end[0].block.id) === true,
    )
    if (left !== undefined) {
      const [{ block, from }, content] = left
      putCaret({ id: block.id, content, pos: from + (left[0] === taker ? text.length : 0) })
    } else if (gone.size > 0) putCaret(gone)
    saved = !(await Promise.all(saves)).includes(false)
    const between = pages.map(({ store }) => {
      const state = store.getState()
      return { state, roots: computeSelectionRoots(state.blocks, gone) }
    })
    if (!saved) return
    await deleteBlocks(between)
    for (const { pageId, store } of pages) {
      for (const [{ block, doc }, content] of ends) {
        if (content === null || !store.getState().blocksById.has(block.id)) continue
        const removed = inlineImageIds(doc.toJSON()).filter(
          (id) => !content.includes(attachmentRef(id)),
        )
        await deleteRemovedPictures(pageId, block.id, removed)
      }
    }
    if (typeof replacement === 'string') return
    takePaste(page ?? null)
    await replacement()
  }
  await holdUndoWhile(page ?? null, write, others)
  return saved
}
