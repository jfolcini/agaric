/**
 * Page mode's copy and cut. With only a caret, or with whole blocks selected,
 * the block keys copy those blocks as block mode does, from the backend, with
 * all they hold. Any other selection, and the system's own *Copy*, take what is
 * selected as the document shows it (`CopyForms`). A paste back into the page it
 * was copied from keeps ProseMirror's own HTML, which names the page's blocks,
 * so a cut and paste moves them (`page-block-ids.ts`).
 */

import { Extension, type Extensions } from '@tiptap/core'
import { type Node as PMNode, Slice } from '@tiptap/pm/model'
import { type EditorState, Plugin, Selection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

import { copyBlocks, reportCopyFailed } from '@/components/block-tree/copy-blocks'
import { CopyForms, pasteForms } from '@/editor/extensions/copy-forms'
import { notifyUnknownNodeTypeToast } from '@/editor/markdown-serialize-toast'
import { serialize } from '@/editor/markdown-serializer'
import { deleteBlocks } from '@/editor/page-mode/page-block-actions'
import { carriedEnd, hiddenBlocks, withSections } from '@/editor/page-mode/page-collapse'
import { blockIndex, depthOf, startOf, subtreeEnd } from '@/editor/page-mode/page-document'
import { pickerOpen, treeRows } from '@/editor/page-mode/page-keys'
import type { PageListSource } from '@/editor/page-mode/page-lists'
import type { PageTaskSource } from '@/editor/page-mode/page-tasks'
import { DocumentLayout, pushDocumentLines } from '@/editor/source-buffer-document'
import { blockIdOf } from '@/editor/token-ids'
import type { DocNode } from '@/editor/types'
import { readText } from '@/lib/clipboard'
import { matchesShortcutBinding } from '@/lib/keyboard-config'
import { computeSelectionRoots } from '@/lib/tree-utils'

/** The last copy made in a page's editor: its Document text, and its blocks as ProseMirror's HTML. */
let lastPageCopy: { view: EditorView; documentText: string; html: string } | null = null

function rememberSlice(view: EditorView, documentText: string, slice: Slice): void {
  const html = view.serializeForClipboard(slice).dom.innerHTML
  lastPageCopy = { view, documentText, html }
}

/** The indices `[first, end)` of the blocks the keys act on as blocks; null where they act on text. */
function wholeBlocks(state: EditorState): { first: number; end: number } | null {
  const { doc, selection } = state
  const { $from, $to } = selection
  const first = $from.index(0)
  const last = Math.min($to.index(0), doc.childCount - 1)
  const end = carriedEnd(state, last)
  if (selection.empty) {
    const block = doc.child(first)
    return isBlank(block) && end === first + 1 ? null : { first, end }
  }
  // From the start of a block to the end of a later one, whose blocks under it, if any, are folded.
  if (first === last || Selection.near(doc.resolve(startOf(doc, first))).from < $from.pos) {
    return null
  }
  if (Selection.near(doc.resolve(startOf(doc, last + 1)), -1).to > $to.pos) return null
  const hidden = hiddenBlocks(state)
  for (let index = last + 1; index < end; index += 1)
    if (!hidden.has(blockIdOf(doc.child(index)) ?? '')) return null
  return { first, end }
}

/** The end of the block shown before the one at `index`, or the start of the first left. */
function caretBefore(state: EditorState, index: number): number {
  const hidden = hiddenBlocks(state)
  let before = index - 1
  while (before > 0 && hidden.has(blockIdOf(state.doc.child(before)) ?? '')) before -= 1
  return startOf(state.doc, Math.max(0, before + 1))
}

/** Delete the blocks `ids` and leave the caret in the block before them, else after. */
export function cutPageBlocks(view: EditorView, ids: readonly string[]): void {
  const { state } = view
  const at = blockIndex(state.doc, ids[0] ?? '')
  if (at === null) return
  const caret = caretBefore(state, at)
  deleteBlocks(ids)(state, (tr) => {
    const $caret = tr.doc.resolve(Math.min(caret, tr.doc.content.size))
    view.dispatch(tr.setSelection(Selection.near($caret, -1)).scrollIntoView())
  })
  view.focus()
}

/** Copy the blocks `ids` of the page, with everything under them, and cut them when `cut`. */
export async function copyPageBlocks(
  view: EditorView,
  ids: readonly string[],
  cut: boolean,
): Promise<boolean> {
  const { state } = view
  const roots = computeSelectionRoots(treeRows(state.doc), withSections(state, ids))
  const slices = roots.map((id) => {
    const index = blockIndex(state.doc, id) ?? 0
    const end = subtreeEnd(state.doc, index)
    return state.doc.slice(startOf(state.doc, index), startOf(state.doc, end)).content
  })
  const documentText = await copyBlocks([roots])
  if (documentText === '' || view.isDestroyed) return documentText !== ''
  const [first, ...rest] = slices
  if (first !== undefined) {
    const content = rest.reduce((all, part) => all.append(part), first)
    rememberSlice(view, documentText, Slice.maxOpen(content))
  }
  if (cut) cutPageBlocks(view, roots)
  return true
}

/** This editor's own HTML for a paste of `documentText`, where its last copy was that. */
const ownHtml = (view: EditorView, documentText: string): string | null =>
  lastPageCopy?.view === view && lastPageCopy.documentText === documentText
    ? lastPageCopy.html
    : null

const isBlank = (block: PMNode): boolean =>
  block.childCount === 1 && block.firstChild?.isTextblock === true && block.content.size === 2

/** Paste the clipboard after block `id` and what it carries, or into the block where it is blank. */
export async function pasteAfterBlock(view: EditorView, id: string): Promise<void> {
  const text = await readText()
  if (text === '' || view.isDestroyed) return
  const { state } = view
  const index = blockIndex(state.doc, id)
  if (index === null) return
  const block = state.doc.child(index)
  const end = carriedEnd(state, index)
  const { tr } = state
  let at = startOf(state.doc, index)
  if (!isBlank(block) || end > index + 1) {
    at = startOf(state.doc, end)
    const paragraph = state.schema.nodes['paragraph']?.create()
    tr.insert(at, block.type.create({ blockId: null, depth: depthOf(block) }, paragraph))
  }
  view.dispatch(tr.setSelection(Selection.near(tr.doc.resolve(at))))
  view.focus()
  pasteForms(view, text, ownHtml(view, text))
}

/** The Document text of a selection over several blocks, as the document holds them. */
function blocksText(
  { doc, selection }: EditorState,
  lists: PageListSource | undefined,
  tasks: PageTaskSource | undefined,
): string | null {
  const { from, to, $from, $to } = selection
  if ($from.depth > 0 && $from.index(0) === $to.index(0)) return null
  const layout = new DocumentLayout()
  const lines: string[] = []
  /** The depths of the block before and those it is under: the blocks can start deeper than they end. */
  const open: number[] = []
  doc.cut(from, to).forEach((block) => {
    while ((open.at(-1) ?? -1) >= depthOf(block)) open.pop()
    const id = blockIdOf(block) ?? ''
    const style = lists?.lists.styleOf(id) ?? 'none'
    const { blank, indent, marker, taskMarker } = layout.place(
      open.length,
      style === 'none' ? '' : style === 'bullet' ? '- ' : '1. ',
      tasks?.blockOf(id)?.todo_state ?? null,
      false,
    )
    open.push(depthOf(block))
    const content = { type: 'doc', content: block.content.toJSON() } as DocNode
    if (blank) lines.push('')
    pushDocumentLines(
      lines,
      indent,
      marker,
      taskMarker,
      serialize(content, notifyUnknownNodeTypeToast),
    )
  })
  return `${lines.join('\n')}\n`
}

const PageCopyKeys = Extension.create({
  name: 'pageCopyKeys',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          handleKeyDown(view, event) {
            const cut = matchesShortcutBinding(event, 'cutBlocks')
            if (!cut && !matchesShortcutBinding(event, 'copyBlocks')) return false
            const { state } = view
            const range = pickerOpen(state) ? null : wholeBlocks(state)
            if (range === null) return false
            const ids: string[] = []
            for (let index = range.first; index < range.end; index += 1)
              ids.push(blockIdOf(state.doc.child(index)) ?? '')
            copyPageBlocks(view, ids, cut).catch(reportCopyFailed)
            return true
          },
        },
      }),
    ]
  },
})

export function pageCopy(
  lists: PageListSource | undefined,
  tasks: PageTaskSource | undefined,
): Extensions {
  return [
    PageCopyKeys,
    CopyForms.configure({
      blocksText: (state) => blocksText(state, lists, tasks),
      onCopied: (view, text) => rememberSlice(view, text, view.state.selection.content()),
      ownHtml,
    }),
  ]
}
