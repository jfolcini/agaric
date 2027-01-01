/**
 * Page mode's copy and cut. With only a caret, or with whole blocks selected,
 * the block keys copy those blocks as block mode does, from the backend, with
 * all they hold. Any other selection, and the system's own *Copy*, take what is
 * selected as the document shows it (`CopyForms`). A cut pasted back into its
 * page once keeps ProseMirror's own HTML, which names the page's blocks, so it
 * moves them (`page-paste.ts`).
 */

import { Extension, type Extensions } from '@tiptap/core'
import { type Node as PMNode, Slice } from '@tiptap/pm/model'
import { type EditorState, Plugin, Selection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

import { copyBlocks, reportCopyFailed } from '@/components/block-tree/copy-blocks'
import { readClipboard, reportPasteFailure } from '@/components/block-tree/use-block-paste'
import { documentTextOf, type ShownBlock } from '@/editor/block-clipboard'
import { CopyForms, pasteForms } from '@/editor/extensions/copy-forms'
import { deleteBlocks } from '@/editor/page-mode/page-block-actions'
import { carriedEnd, hiddenBlocks, withSections } from '@/editor/page-mode/page-collapse'
import { blockIndex, depthOf, startOf, subtreeEnd } from '@/editor/page-mode/page-document'
import { pickerOpen, treeRows } from '@/editor/page-mode/page-keys'
import type { PageListSource } from '@/editor/page-mode/page-lists'
import { makeRoom } from '@/editor/page-mode/page-paste'
import type { PageTaskSource } from '@/editor/page-mode/page-tasks'
import { copiedAgain, pasteFiles, rememberCut } from '@/editor/pasted-input'
import { blockIdOf, holdsId } from '@/editor/token-ids'
import { type CopiedForms, lastCopied } from '@/lib/clipboard'
import { holdPastesUntil } from '@/lib/copy-in-flight'
import { matchesShortcutBinding } from '@/lib/keyboard-config'
import { computeSelectionRoots } from '@/lib/tree-utils'

/** The last cut made in a page's editor, `copy` on the clipboard: the blocks its first paste moves, and it as ProseMirror's HTML. */
let lastPageCut: {
  view: EditorView
  copy: CopiedForms | null
  documentText: string
  ids: string[]
  html: string
} | null = null

/**
 * `ids`, none where it was parts of blocks, were cut as `slice`, `documentText` on the clipboard.
 * `moved` are the blocks that only its first paste moves: a later one copies them, files and all.
 */
function rememberPageCut(
  view: EditorView,
  documentText: string,
  ids: string[],
  slice: Slice,
  moved = ids,
) {
  const html = view.serializeForClipboard(slice).dom.innerHTML
  lastPageCut = { view, copy: lastCopied(), documentText, ids: moved, html }
  rememberCut(ids, documentText)
}

/** Whether `selection` ends where a later block than its first starts, so takes nothing of it. */
const endsBeforeBlock = ({ doc, selection: { $from, $to } }: EditorState): boolean => {
  const last = $to.index(0)
  return (
    last > $from.index(0) &&
    last < doc.childCount &&
    $to.pos <= Selection.near(doc.resolve(startOf(doc, last))).from
  )
}

/** The indices `[first, end)` of the blocks the keys act on as blocks; null where they act on text. */
function wholeBlocks(state: EditorState): { first: number; end: number } | null {
  const { doc, selection } = state
  const { $from, $to } = selection
  const first = $from.index(0)
  const toStart = endsBeforeBlock(state)
  const last = toStart ? $to.index(0) - 1 : Math.min($to.index(0), doc.childCount - 1)
  const end = carriedEnd(state, last)
  if (selection.empty) {
    const block = doc.child(first)
    return isBlank(block) && end === first + 1 ? null : { first, end }
  }
  // From the start of a block to the end of a later one or the start of the next, whose blocks
  // under it, if any, are folded.
  if (
    (first === last && !toStart) ||
    Selection.near(doc.resolve(startOf(doc, first))).from < $from.pos
  ) {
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
  if (!cut) return true
  const [first, ...rest] = slices
  if (first !== undefined) {
    const content = rest.reduce((all, part) => all.append(part), first)
    // Closed: whole blocks, which join no text where they land (`page-paste.ts`).
    rememberPageCut(view, documentText, roots, new Slice(content, 0, 0))
  }
  cutPageBlocks(view, roots)
  return true
}

/** The blocks `[first, end)` less those under another of them. */
const rootsIn = ({ doc }: EditorState, { first, end }: { first: number; end: number }): string[] =>
  computeSelectionRoots(
    treeRows(doc),
    Array.from({ length: end - first }, (_, i) => blockIdOf(doc.child(first + i)) ?? ''),
  )

/**
 * This editor's own HTML for a paste of `documentText`, where its last cut was that and its
 * blocks are not back in the page: a second paste copies them, from the text, which holds all.
 */
function ownHtml(view: EditorView, documentText: string): string | null {
  if (lastPageCut?.view !== view || lastPageCut.documentText !== documentText) return null
  const { copy, ids, html } = lastPageCut
  if (copiedAgain(copy, documentText)) return null
  return ids.some((id) => holdsId(view.state.doc, id)) ? null : html
}

const isBlank = (block: PMNode): boolean =>
  block.childCount === 1 && block.firstChild?.isTextblock === true && block.content.size === 2

/** Paste the clipboard after block `id` and what it carries, or into the block where it is blank. */
export async function pasteAfterBlock(view: EditorView, id: string): Promise<void> {
  const clipboard = await readClipboard().catch(reportPasteFailure)
  if (!clipboard || view.isDestroyed) return
  const { html, plain, files } = clipboard
  if (html === '' && plain === '' && files.length === 0) return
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
  view.dispatch(makeRoom(tr.setSelection(Selection.near(tr.doc.resolve(at)))))
  view.focus()
  // The rest of a clipboard with files only describes them (`pastedFiles`).
  if (files.length > 0) pasteFiles(view.dom, files)
  else pasteForms(view, plain, ownHtml(view, plain) ?? (html === '' ? null : html))
}

/** What the selection holds of each block, and whether that is all of it. */
function selectedBlocks(state: EditorState): { block: PMNode; id: string; whole: boolean }[] {
  const { doc } = state
  const { from, to, $from, $to } = state.selection
  const end = endsBeforeBlock(state) ? startOf(doc, $to.index(0)) : to
  return doc.cut(from, end).children.map((block, i) => ({
    block,
    id: blockIdOf(block) ?? '',
    whole: block.nodeSize === doc.child($from.index(0) + i).nodeSize,
  }))
}

/** The Document text of a selection over several blocks, as the document holds them. */
function blocksText(
  state: EditorState,
  lists: PageListSource | undefined,
  tasks: PageTaskSource | undefined,
): string | null {
  const { $from, $to } = state.selection
  if ($from.depth > 0 && $from.index(0) === $to.index(0)) return null
  const blocks = selectedBlocks(state).map(({ block, id, whole }): ShownBlock => ({
    depth: depthOf(block),
    style: lists?.lists.styleOf(id) ?? 'none',
    todoState: tasks?.blockOf(id)?.todo_state ?? null,
    doc: { type: 'doc', content: block.content.toJSON() },
    files: whole ? (tasks?.attachmentsOf(id) ?? []) : [],
    properties: tasks?.propertiesOf(id) ?? [],
  }))
  return documentTextOf(blocks)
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
            holdPastesUntil(copyPageBlocks(view, rootsIn(state, range), cut)).catch(
              reportCopyFailed,
            )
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
      onCut: (view, text) => {
        const { state } = view
        const range = wholeBlocks(state)
        const slice = state.selection.content()
        if (range !== null) return rememberPageCut(view, text, rootsIn(state, range), slice)
        const withFiles = selectedBlocks(state).flatMap(({ id, whole }) =>
          whole && tasks?.attachmentsOf(id).length ? [id] : [],
        )
        const first = blockIdOf(state.doc.child(state.selection.$from.index(0))) ?? ''
        // Closed, so that a block with files stays one where it lands: in another's text they have no place.
        const closed = withFiles.includes(first)
        rememberPageCut(view, text, [], closed ? new Slice(slice.content, 0, 0) : slice, withFiles)
      },
      ownHtml,
    }),
  ]
}
