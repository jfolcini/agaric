/**
 * Land a paste the editor routed to the block path, into the block
 * it was made in, and offer to take it back.
 *
 * The editor sends the block's text before and after the selection (the
 * `splice`); `paste_blocks` puts what is pasted into that text, in the place of
 * an empty block, or above or below the block, as one write and one undo entry.
 *
 * The roving editor still holds the pre-paste document, and the tree's reload
 * unmounts the focused block, which saves what the editor holds as a draft and
 * flushes it over the block. So the editor is remounted on the anchor's new
 * text as soon as the paste returns, before the reload (`onPasted`). For the
 * same reason a pending debounced commit is flushed first (`flushActiveDraft`,
 * as the slash commands do), and the toast's actions leave the pasted blocks
 * before they undo and then open the block pasted into again. After the reload
 * the caret goes where a text editor leaves it: at the end of what was pasted.
 * Both mounts replace the document, so what is typed until then is kept, and
 * goes there too, also when the editor has moved on (`writeAtJoin`).
 *
 * A paste of several blocks from elsewhere raises a toast: **Undo** reverts the
 * paste, **Paste as text** reverts it and puts the text into the block as
 * literal lines (`asText`, computed by the editor at paste time). Both act only
 * while the paste is still the page's latest undo entry; otherwise they would
 * revert something else.
 */

import type { Node as PMNode } from '@tiptap/pm/model'
import { flushSync } from 'react-dom'
import type { StoreApi } from 'zustand'

import { clearHistory } from '@/editor/clear-history'
import type { PasteBlocksDetail } from '@/editor/extensions/html-paste'
import { parse } from '@/editor/markdown-serializer'
import { pasteFiles } from '@/editor/pasted-input'
import { asLinesOf } from '@/editor/pasted-text'
import { keepTypedDuringPaste, onOneLine, typeInto } from '@/editor/type-ahead'
import type { RovingEditorHandle } from '@/editor/use-roving-editor'
import { offerUndo } from '@/hooks/undo-message'
import { performPageUndo } from '@/hooks/useUndoShortcuts'
import { flushActiveDraft } from '@/lib/active-draft-flush'
import type { PasteInput } from '@/lib/bindings'
import { t } from '@/lib/i18n'
import type { ListStyle } from '@/lib/list-style'
import { notify } from '@/lib/notify'
import type { TodoState } from '@/lib/task-states'
import { useBlockStore } from '@/stores/blocks'
import type { PageBlockState } from '@/stores/page-blocks'
import { latestUndoEntry, type UndoStackEntry } from '@/stores/undo'
import { classifyUnmountFlush, settlePendingSaves, trackPendingSave } from '@/stores/unmount-flush'

export interface PasteIntoBlockTarget {
  /** The focused block the paste lands in. */
  blockId: string
  /** The page the undo entry belongs to. */
  rootParentId: string | null
  pageStore: StoreApi<PageBlockState>
  /** The list style a block has, for the lines pasted into an empty one. */
  listStyleOf: (blockId: string) => ListStyle
  /** Has the tree read the blocks' properties now, and not once they scroll into view. */
  loadProperties: (blockIds: readonly string[]) => Promise<void>
  /** The live roving editor (read at each use: its handle changes). */
  rovingEditor: () => RovingEditorHandle
}

/** What the editor's paste carries (all but `input` only from the editor). */
export type PastePayload = Pick<PasteBlocksDetail, 'input'> &
  Partial<Pick<PasteBlocksDetail, 'splice' | 'asText' | 'pictures'>>

/** Show `content` in the editor if it is still on the target block. */
function remount(target: PasteIntoBlockTarget, content: string): void {
  const editor = target.rovingEditor()
  if (editor.activeBlockId !== target.blockId) return
  editor.mount(target.blockId, content, { cursorPlacement: 'end' })
}

/** The inline positions `node` holds: one per character and per inline atom. */
export function inlineSize(node: PMNode): number {
  let size = 0
  node.descendants((child) => {
    if (child.isInline) size += child.nodeSize
    return !child.isInline
  })
  return size
}

/** The position in `doc` that its last `tail` inline positions follow. */
export function posBeforeTail(doc: PMNode, tail: number): number | null {
  let skip = Math.max(0, inlineSize(doc) - tail)
  let pos: number | null = null
  doc.descendants((child, offset) => {
    if (pos !== null) return false
    if (!child.isInline) return true
    if (skip < child.nodeSize) pos = offset + skip
    else skip -= child.nodeSize
    return false
  })
  return pos
}

/**
 * Put the editor on the last pasted block with the caret just before `after`,
 * the text the paste joined to its end, if the editor is still on the target.
 */
function caretAtJoin(target: PasteIntoBlockTarget, ids: readonly string[], after: string): void {
  const handle = target.rovingEditor()
  const last = ids.at(-1)
  if (last === undefined || handle.activeBlockId !== target.blockId) return
  const content = target.pageStore.getState().blocksById.get(last)?.content ?? ''
  handle.mount(last, content, { cursorPlacement: 'end' })
  const editor = handle.editor
  if (last !== target.blockId) {
    // Now, as a block saves only what is typed once React shows it focused.
    flushSync(() => useBlockStore.getState().setFocused(last))
    // As Enter's `focusCreated`: the commit dropped the editor's focus.
    editor?.view.focus()
  }
  if (editor === null || after === '') return
  const pos = posBeforeTail(editor.state.doc, inlineSize(editor.schema.nodeFromJSON(parse(after))))
  if (pos !== null) editor.commands.setTextSelection(pos)
}

/** Write `typed` where a paste ends that landed as `ids`, just before `after`, with no editor there. */
export function writeAtJoin(
  pageStore: StoreApi<PageBlockState>,
  id: string,
  after: string,
  typed: string,
): void {
  const text = onOneLine(typed)
  const content = pageStore.getState().blocksById.get(id)?.content
  if (text === '' || content == null) return
  const tail = content.endsWith(after) ? after : ''
  const head = content.slice(0, content.length - tail.length)
  // Not on the last line of a code block or a table, nor on a divider.
  const gap = tail === '' && /\n|^[-*_]+$/.test(head) ? '\n' : ''
  void pageStore.getState().edit(id, head + gap + text + tail, { merge: false })
}

/**
 * Leave the caret at the end of a paste that landed as `ids`, and `typed` before it. True when the
 * editor has gone on to another block by then, and `typed` is written with a change of its own.
 */
function endPaste(
  target: PasteIntoBlockTarget,
  ids: readonly string[],
  spliceAfter: string,
  typed: string,
): boolean {
  const { activeBlockId, editor } = target.rovingEditor()
  const last = ids.at(-1) ?? target.blockId
  const after = ids.length === 0 || ids.includes(target.blockId) ? spliceAfter : ''
  if (activeBlockId !== target.blockId) {
    writeAtJoin(target.pageStore, last, after, typed)
    return onOneLine(typed) !== ''
  }
  caretAtJoin(target, ids, after)
  if (editor === null || typed === '') return false
  // A pasted divider is selected, and a letter would replace it.
  if (!editor.state.selection.empty) editor.commands.createParagraphNear()
  typeInto(editor.view, typed)
  return false
}

/**
 * Revert the paste, if it is still the page's latest undo entry, and with
 * `literal` put its text into the block as literal lines: a change of
 * `baseText`, what the editor held before the paste.
 */
async function undoPaste(
  target: PasteIntoBlockTarget,
  pageId: string,
  entry: UndoStackEntry,
  pasted: readonly string[],
  literal?: { asText: string; baseText: string | undefined },
): Promise<void> {
  if (latestUndoEntry(pageId) !== entry) {
    notify(t('block.pasteUndoStale'))
    return
  }
  const focused = useBlockStore.getState().focusedBlockId
  const inPaste = focused === target.blockId || (focused !== null && pasted.includes(focused))
  if (inPaste) useBlockStore.getState().setFocused(null)
  if ((await performPageUndo(pageId)) && literal !== undefined) {
    const { asText, baseText } = literal
    await target.pageStore.getState().edit(target.blockId, asText, { baseText })
  }
  if (!inPaste || useBlockStore.getState().focusedBlockId !== null) return
  const back = target.pageStore.getState().blocksById.get(target.blockId)
  if (back === undefined) return
  useBlockStore.getState().setFocused(back.id)
  target.rovingEditor().mount(back.id, back.content ?? '', { cursorPlacement: 'end' })
}

/**
 * Paste `clipboardData` at the caret as the editor's own paste does, and save it, so that it is in
 * the undo entry open now and not in the editor's own history.
 */
export async function pasteAtCaret(
  pageStore: StoreApi<PageBlockState>,
  rovingEditor: () => RovingEditorHandle | null,
  clipboardData: DataTransfer,
): Promise<void> {
  const id = rovingEditor()?.activeBlockId
  const view = rovingEditor()?.editor?.view
  if (id == null || view === undefined) return
  view.dom.dispatchEvent(
    new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }),
  )
  await settlePendingSaves(id)
  const { activeBlockId, editor } = rovingEditor() ?? {}
  // Before the save has answered: a Ctrl+Z meanwhile takes the entry, not the paste alone.
  if (activeBlockId === id && editor) clearHistory(editor)
  await flushActiveDraft()
  const handle = rovingEditor()
  const text = handle?.getMarkdown() ?? null
  if (handle?.activeBlockId !== id || text === null) return
  const { originalMarkdown: loaded, storedMarkdown: baseText, mountCount } = handle
  if (text === baseText || classifyUnmountFlush(loaded, text).kind === 'edit') return
  // A tag, property line or task marker is read as one when the block is left. Until then the paste
  // is saved as it reads, to be in the entry too.
  if (!(await pageStore.getState().edit(id, text, { baseText }))) return
  if (rovingEditor()?.activeBlockId !== id || rovingEditor()?.mountCount !== mountCount) return
  handle.markCommitted(text)
  handle.readAsTyped(loaded)
}

/** Paste `payload` into the target block; see the module doc. */
export function pasteIntoBlock(target: PasteIntoBlockTarget, payload: PastePayload): Promise<void> {
  // The block is blank until the paste answers, so an Escape meanwhile must
  // not let the empty-block cleanup delete it from under the paste.
  return trackPendingSave(target.blockId, landPaste(target, payload))
}

/** `input` as it goes into the target: plain lines into an empty task or list block as more of them. */
function inputFor(target: PasteIntoBlockTarget, { input, splice }: PastePayload): PasteInput {
  if (input.kind === 'blocks' || splice?.before !== '' || splice.after !== '') return input
  const block = target.pageStore.getState().blocksById.get(target.blockId)
  const todoState = (block?.todo_state ?? null) as TodoState | null
  const style = target.listStyleOf(target.blockId)
  return { kind: 'text', text: asLinesOf(input.text, todoState, style) }
}

async function landPaste(target: PasteIntoBlockTarget, payload: PastePayload): Promise<void> {
  const { splice, asText, pictures = [] } = payload
  const input = inputFor(target, payload)
  const pageId = target.rootParentId
  const editor = target.rovingEditor()
  const baseText = editor.activeBlockId === target.blockId ? editor.getMarkdown() : null
  const view = editor.editor?.view
  const kept = splice && view && baseText !== null ? keepTypedDuringPaste(view) : null
  let pushed: UndoStackEntry | undefined
  let ids: string[] = []
  let wrote = false
  try {
    await flushActiveDraft()
    ids = await target.pageStore
      .getState()
      .pasteBlocks(target.blockId, input, splice, (content) => {
        if (content !== null) remount(target, content)
        // Not after the reload, which waits for other writes: their entries land on the paste's.
        if (pageId !== null) pushed = latestUndoEntry(pageId)
      })
    // The line then has its bullet or number as the caret gets there. Android's keyboard counts that
    // as text: put in later, it leaves the keyboard out of step, and its next word goes over the
    // pasted one.
    if (kept) await target.loadProperties(ids)
  } finally {
    // Before the caret goes: that takes the focus from the editor for a moment.
    const typed = kept?.() ?? ''
    if (splice) wrote = endPaste(target, ids, splice.after, typed)
  }
  const { activeBlockId, editor: landed } = target.rovingEditor()
  if (landed && activeBlockId === (ids.at(-1) ?? target.blockId))
    pasteFiles(landed.view.dom, pictures)
  if (ids.length < 2 || pageId == null || input.kind === 'blocks') return
  const entry = pushed
  const message = t('block.pastedBlocks', { count: ids.length })
  // Another write is about to push its entry on the paste's, as `endPaste` does, so neither could
  // take the paste back.
  if (entry === undefined || wrote) {
    notify(message)
    return
  }
  offerUndo(message, entry.refs ?? [], () => void undoPaste(target, pageId, entry, ids), {
    ...(asText !== undefined && {
      cancel: {
        label: t('block.pasteAsText'),
        onClick: () =>
          void undoPaste(target, pageId, entry, ids, { asText, baseText: baseText ?? undefined }),
      },
    }),
  })
}
