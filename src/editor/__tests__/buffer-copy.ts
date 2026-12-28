import { Editor } from '@tiptap/core'

import { linesContent, sourceBufferExtensions } from '@/editor/source-buffer'

/** What *Edit as Markdown* puts on the clipboard for a copy of all of `text`, its first line `lineId`'s. */
export function copiedFromBuffer(text: string, lineId = '01J0000000000000000000000Z') {
  const buffer = new Editor({
    element: document.createElement('div'),
    extensions: sourceBufferExtensions([lineId]),
    content: linesContent({ text, lineIds: [lineId] }),
  })
  buffer.commands.selectAll()
  const data = new DataTransfer()
  buffer.view.dom.dispatchEvent(
    new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }),
  )
  buffer.destroy()
  return { text: data.getData('text/plain'), html: data.getData('text/html') }
}
