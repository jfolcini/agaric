/**
 * Copy and cut of an editor's own selection, by a key or the system's *Copy*.
 * A copy has the forms every copy of blocks has (`block-clipboard.ts`), where
 * ProseMirror's own carries the app's classes and styles, and raw text. What a
 * paste reads of them is `pasted-input.ts`.
 */

import { Extension } from '@tiptap/core'
import { type EditorState, Plugin } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

import { cellsText, copiedForms, copiedTextForms } from '@/editor/block-clipboard'
import { notifyUnknownNodeTypeToast } from '@/editor/markdown-serialize-toast'
import { serialize } from '@/editor/markdown-serializer'
import { PAGE_BLOCK } from '@/editor/page-mode/page-document'
import { copiedDocumentText, isBufferCopy } from '@/editor/pasted-input'
import type { DocNode } from '@/editor/types'
import { type CopiedForms, rememberCopy, writeCopy } from '@/lib/clipboard'

/**
 * The selection's content within one block. Text within one paragraph, heading
 * or code line is text alone, so a few words of a heading paste as words.
 */
export function selectedText({
  doc,
  selection,
  schema,
}: Pick<EditorState, 'doc' | 'selection' | 'schema'>): DocNode {
  const { $from, $to, from, to } = selection
  const { parent } = $from
  if ($from.sameParent($to) && parent.isTextblock) {
    const text = parent.cut($from.parentOffset, $to.parentOffset)
    if (!text.textContent.includes('\n')) {
      const paragraph = schema.nodes['paragraph']?.create(null, text.content)
      return { type: 'doc', content: [paragraph?.toJSON()] }
    }
  }
  const { content } = doc.cut(from, to)
  const block = content.firstChild
  return {
    type: 'doc',
    content: (block?.type.name === PAGE_BLOCK ? block.content : content).toJSON(),
  }
}

const selectedForms = (state: EditorState): CopiedForms => {
  const doc = selectedText(state)
  return copiedTextForms(doc, serialize(doc, notifyUnknownNodeTypeToast))
}

/** Copy the text selected in `view`, for a menu, which has no `copy` event to answer. */
export async function copySelectedText(view: EditorView, cut: boolean): Promise<void> {
  await writeCopy(selectedForms(view.state))
  if (cut) view.dispatch(view.state.tr.deleteSelection())
  view.focus()
}

/** Paste `text`, or `html` where there is any, as a key press with it on the clipboard does. */
export function pasteForms(view: EditorView, text: string, html: string | null): void {
  const clipboardData = new DataTransfer()
  clipboardData.setData('text/plain', text)
  if (html !== null) clipboardData.setData('text/html', html)
  view.dom.dispatchEvent(
    new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }),
  )
}

export interface CopyFormsOptions {
  /** The Document text of a selection over several blocks; null within one. */
  blocksText: (state: EditorState) => string | null
  /** Before a cut takes the selection, `documentText` on the clipboard. */
  onCut: (view: EditorView, documentText: string) => void
  /** ProseMirror's own HTML for a paste of `documentText`, where this editor made that cut. */
  ownHtml: (view: EditorView, documentText: string) => string | null
}

export const CopyForms = Extension.create<CopyFormsOptions>({
  name: 'copyForms',
  // Ahead of TipTap's own text of a selection.
  priority: 101,
  addOptions() {
    return { blocksText: () => null, onCut: () => {}, ownHtml: () => null }
  },
  addProseMirrorPlugins() {
    const { blocksText, onCut, ownHtml } = this.options
    // The paste event handed on below, which is not to be read again.
    let handedOn = false
    const copy = (view: EditorView, event: ClipboardEvent, isCut = false): boolean => {
      const { state } = view
      // A selection of table cells is more than one range, which ProseMirror's own copy knows.
      if (event.clipboardData === null || state.selection.empty) return false
      if (state.selection.ranges.length > 1) return false
      const blocks = blocksText(state)
      const forms = blocks === null ? selectedForms(state) : copiedForms(blocks)
      if (forms.documentText === '') return false
      event.preventDefault()
      event.clipboardData.clearData()
      event.clipboardData.setData('text/html', forms.html)
      event.clipboardData.setData('text/plain', forms.text)
      rememberCopy(forms)
      if (isCut) onCut(view, forms.documentText)
      return true
    }
    return [
      new Plugin({
        props: {
          clipboardTextSerializer({ content }, { state }) {
            if (!('$headCell' in state.selection)) return ''
            // The rows, or the table whole.
            const rows =
              content.firstChild?.type.name === 'table' ? content.firstChild.content : content
            return cellsText(rows.toJSON())
          },
          handleDOMEvents: {
            copy: (view, event) => copy(view, event),
            cut(view, event) {
              if (!copy(view, event, true)) return false
              view.dispatch(
                view.state.tr.deleteSelection().scrollIntoView().setMeta('uiEvent', 'cut'),
              )
              return true
            },
            paste(view, event) {
              if (handedOn || view.state.selection.$from.parent.type.spec.code) return false
              const data = event.clipboardData
              const html = data?.getData('text/html') ?? ''
              const plain = data?.getData('text/plain') ?? ''
              if (isBufferCopy(html)) {
                event.preventDefault()
                pasteForms(view, plain, null)
                return true
              }
              const text = copiedDocumentText(html, plain)
              const own = text === null ? null : ownHtml(view, text)
              if (text === null || own === null) return false
              event.preventDefault()
              handedOn = true
              pasteForms(view, text, own)
              handedOn = false
              return true
            },
          },
        },
      }),
    ]
  },
})
