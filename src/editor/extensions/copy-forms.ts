/**
 * Copy, cut and paste of an editor's own selection, by a key or the system's
 * *Copy*. A copy has the forms every copy of blocks has (`block-clipboard.ts`),
 * where ProseMirror's own carries the app's classes and styles, and raw text. A
 * paste of a copy of ours is handed on as the Document text it carries, so
 * every paste path reads it as it reads that text.
 */

import { Extension } from '@tiptap/core'
import { type EditorState, Plugin } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

import { copiedForms, copiedTextForms, documentTextIn } from '@/editor/block-clipboard'
import { notifyUnknownNodeTypeToast } from '@/editor/markdown-serialize-toast'
import { serialize } from '@/editor/markdown-serializer'
import { insideListOrTable, PAGE_BLOCK } from '@/editor/page-mode/page-document'
import type { DocNode } from '@/editor/types'
import { type CopiedForms, plainCopySource, rememberCopy } from '@/lib/clipboard'

/**
 * The selection's content within one block. Text within one paragraph, heading
 * or code line is text alone, so a few words of a heading paste as words.
 */
function selectedText({ doc, selection, schema }: EditorState): DocNode {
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
  /** After a copy put `documentText` on the clipboard. */
  onCopied: (view: EditorView, documentText: string) => void
  /** ProseMirror's own HTML for a paste of `documentText`, where this editor made that copy. */
  ownHtml: (view: EditorView, documentText: string) => string | null
}

export const CopyForms = Extension.create<CopyFormsOptions>({
  name: 'copyForms',
  addOptions() {
    return { blocksText: () => null, onCopied: () => {}, ownHtml: () => null }
  },
  addProseMirrorPlugins() {
    const { blocksText, onCopied, ownHtml } = this.options
    // The paste event handed on below, which is not to be read again.
    let handedOn = false
    const copy = (view: EditorView, event: ClipboardEvent): boolean => {
      const { state } = view
      // A selection of table cells is more than one range, which ProseMirror's own copy knows.
      if (event.clipboardData === null || state.selection.empty) return false
      if (state.selection.ranges.length > 1) return false
      const blocks = blocksText(state)
      let forms: CopiedForms
      if (blocks === null) {
        const doc = selectedText(state)
        forms = copiedTextForms(doc, serialize(doc, notifyUnknownNodeTypeToast))
      } else {
        forms = copiedForms(blocks)
      }
      if (forms.documentText === '') return false
      event.preventDefault()
      event.clipboardData.clearData()
      event.clipboardData.setData('text/html', forms.html)
      event.clipboardData.setData('text/plain', forms.text)
      rememberCopy(forms)
      onCopied(view, forms.documentText)
      return true
    }
    return [
      new Plugin({
        props: {
          handleDOMEvents: {
            copy,
            cut(view, event) {
              if (!copy(view, event)) return false
              view.dispatch(
                view.state.tr.deleteSelection().scrollIntoView().setMeta('uiEvent', 'cut'),
              )
              return true
            },
            paste(view, event) {
              if (handedOn) return false
              const text = event.clipboardData?.getData('text/plain') ?? ''
              const html = event.clipboardData?.getData('text/html') ?? ''
              const { $from } = view.state.selection
              const documentText = html === '' ? plainCopySource(text) : documentTextIn(html)
              if (documentText === null || $from.parent.type.spec.code === true) return false
              // Several lines go into a list or a table as they are, so there without markers' escapes.
              const asRead = insideListOrTable($from) && documentText.trimEnd().includes('\n')
              event.preventDefault()
              handedOn = true
              pasteForms(view, asRead ? text : documentText, ownHtml(view, documentText))
              handedOn = false
              return true
            },
          },
        },
      }),
    ]
  },
})
