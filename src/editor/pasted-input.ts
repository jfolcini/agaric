/**
 * What a paste brings, read the same wherever it lands: a block's editor
 * (`html-paste.ts`), page mode (`page-paste.ts`) or a block selection
 * (`use-block-paste.ts`).
 *
 * A copy or cut made in Agaric carries its blocks as Document text, base64 of
 * its UTF-8, in a `data-agaric-blocks` attribute of its HTML; those are pasted,
 * whatever else the clipboard holds. A copy of blocks ends its last line, which
 * tells it from a copy of words within a block (`ownCopy`). A cut also leaves the ids of its
 * blocks here, so that a paste of it moves them (`paste_blocks`).
 */

import { outsideText } from '@/editor/pasted-text'
import { parsePastedText } from '@/editor/source-buffer-document'
import type { PasteInput } from '@/lib/bindings'
import { type CopiedForms, lastCopied, plainCopySource } from '@/lib/clipboard'
import { carriesFiles } from '@/lib/file-drag'
import { logger } from '@/lib/logger'
import { carriesPage } from '@/lib/page-drag'

export const COPIED_BLOCKS_ATTRIBUTE = 'data-agaric-blocks'

/** Marks the lines a copy from *Edit as Markdown* puts on the clipboard. */
export const SOURCE_LINE_ATTR = 'data-source-line'

/**
 * Whether `html` is a copy from *Edit as Markdown*, which is for a paste into a buffer, where its
 * lines keep their ids; anywhere else they are their text, as from a text file. Markdown previews
 * number their lines in the same attribute, which a buffer leaves empty.
 */
export const isBufferCopy = (html: string): boolean => html.includes(`${SOURCE_LINE_ATTR}=""`)

export type PastedBlocksInput = Extract<PasteInput, { kind: 'blocks' }>

/**
 * Parse a clipboard HTML string and return its `body` iff it is "usable" —
 * after stripping tags it carries some visible text AND it actually contains
 * at least one HTML tag (a `text/html` that is really just escaped plain
 * text has no element children and is better handled by the plain-text
 * path). Browsers commonly wrap a copied fragment in
 * `<html><body><!--StartFragment-->…<!--EndFragment--></body></html>`, so the
 * wrapper alone (no inner text) is correctly rejected. Returns `null` when
 * unusable or unavailable (no `DOMParser`).
 *
 * The single parse point for the whole paste path: `handlePaste`
 * calls this ONCE to both decide usability and obtain the `body` it threads
 * into `convertAndInsert`, so the identical clipboard string is DOM-parsed
 * once, and the blocking half happens on the main thread only once before
 * `handlePaste` can return.
 *
 * A `null` return IS `handlePaste`'s "not usable" answer — the handler returns
 * false and the paste falls through to the plain-text path — so the usability
 * assertions belong here and nowhere else. A host with no
 * `DOMParser` gets `null` too, so the browser's default paste runs there;
 * every environment this app ships to has one.
 *
 * @internal Exported for testing.
 */
export function parseUsableHtmlBody(html: string): HTMLElement | null {
  if (html === '' || typeof DOMParser === 'undefined') return null
  const { body } = new DOMParser().parseFromString(html, 'text/html')
  if (body.querySelector('*') === null) return null
  if (body.textContent.trim().length === 0) return null
  return body
}

/**
 * The files a paste attaches. A program that copies text as HTML can put a picture of it beside it,
 * as Excel does with its cells: the text is what is pasted then.
 */
export function pastedFiles(data: DataTransfer): File[] {
  if (data.files.length === 0 || parseUsableHtmlBody(data.getData('text/html')) !== null) return []
  return Array.from(data.files)
}

/** Below this many base64 characters a picture is a dot that spaces or counts, not one to see. */
const TINY_PICTURE = 200

/** The picture an address of `type` and base64 `data` holds; null for a dot and what does not read. */
function pictureOf(type: string, data: string): File | null {
  if (data.length < TINY_PICTURE) return null
  try {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
    return new File([bytes], `image.${type.slice('image/'.length)}`, { type })
  } catch (err) {
    logger.warn('pastedInput', 'unreadable picture in pasted HTML', { type }, err)
    return null
  }
}

/**
 * A clipboard of another program without the pictures its HTML holds in itself (`data:`), whose
 * bytes no text should hold, and those as files to attach. The plain text of a picture alone is what
 * describes it, and goes with it.
 */
export function takePictures(
  html: string,
  plain: string,
): { html: string; plain: string; pictures: File[] } {
  if (!html.includes('data:image/') || html.includes('data-pm-slice'))
    return { html, plain, pictures: [] }
  const { body } = new DOMParser().parseFromString(html, 'text/html')
  const pictures: File[] = []
  for (const img of body.querySelectorAll('img[src^="data:"]')) {
    const [, type, data] =
      /^data:(image\/(?:png|jpeg|gif|webp));base64,(.*)$/s.exec(img.getAttribute('src') ?? '') ?? []
    img.removeAttribute('src')
    const picture = type && data ? pictureOf(type, data) : null
    if (picture === null) continue
    img.removeAttribute('alt')
    pictures.push(picture)
  }
  const isPicture = pictures.length > 0 && body.textContent.trim() === ''
  return { html: body.innerHTML, plain: isPicture ? '' : plain, pictures }
}

/** Paste `data` in the editor `dom`, as a key press with it on the clipboard does. */
export function pasteData(dom: HTMLElement, data: DataTransfer): void {
  dom.dispatchEvent(
    new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
  )
}

/** Paste `files` in the editor `dom`, which attaches them where its caret is. */
export function pasteFiles(dom: HTMLElement, files: readonly File[]): void {
  if (files.length === 0) return
  const data = new DataTransfer()
  for (const file of files) data.items.add(file)
  pasteData(dom, data)
}

/** Whether a drag brings text or an address: its types are all a `dragover` may read of it. */
export const carriesText = (data: DataTransfer): boolean =>
  !carriesFiles(data) &&
  !carriesPage(data) &&
  ['text/plain', 'text/html', 'text/uri-list'].some((type) => data.types.includes(type))

/** The text or address a drop brings, as the clipboard has it for a paste; null for anything else. */
export function droppedText(data: DataTransfer | null): DataTransfer | null {
  if (data === null || !carriesText(data)) return null
  const dropped = new DataTransfer()
  dropped.setData('text/html', data.getData('text/html'))
  dropped.setData('text/plain', data.getData('text/plain') || data.getData('text/uri-list'))
  return dropped
}

/** The Document text `html` carries, if it was copied in Agaric. */
function copiedSource(html: string): string | null {
  if (!html.includes(COPIED_BLOCKS_ATTRIBUTE) || typeof DOMParser === 'undefined') return null
  const encoded = new DOMParser()
    .parseFromString(html, 'text/html')
    .querySelector(`[${COPIED_BLOCKS_ATTRIBUTE}]`)
    ?.getAttribute(COPIED_BLOCKS_ATTRIBUTE)
  if (encoded == null) return null
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0)))
  } catch (err) {
    logger.warn('pastedInput', 'unreadable copied blocks; pasting the rest', undefined, err)
    return null
  }
}

/** The Document text of a copy of ours; null for a clipboard from elsewhere. */
export function copiedDocumentText(html: string, plain: string): string | null {
  return html === '' ? plainCopySource(plain) : copiedSource(html)
}

/** The blocks last cut, the text the cut put on the clipboard, and that copy. */
let lastCut: { ids: string[]; text: string; copy: CopiedForms | null } | null = null

/** `ids`, in document order and none under another, were cut with `text` as their copy. */
export function rememberCut(ids: string[], text: string): void {
  lastCut = ids.length === 0 ? null : { ids, text, copy: lastCopied() }
}

/**
 * Whether a later copy than `cut` reads as `text` too, so a paste of `text` is not that cut's.
 * One that reads otherwise leaves the cut to a paste from the system's clipboard history.
 */
export const copiedAgain = (cut: CopiedForms | null, text: string): boolean =>
  lastCopied() !== cut && lastCopied()?.documentText === text

/** The blocks last cut, where a paste of `text` is that cut's. */
const cutAs = (text: string): string[] =>
  lastCut?.text === text && !copiedAgain(lastCut.copy, text) ? lastCut.ids : []

/**
 * What a copy made in Agaric holds: blocks, or the Markdown of words within one
 * as text. Null for a clipboard from elsewhere.
 */
export function ownCopy(html: string, plain: string): PasteInput | null {
  // A menu's paste may read the text alone, which `readText` gives as the Document text.
  const copied = copiedDocumentText(html, plain) ?? (plain === lastCut?.text ? plain : null)
  if (copied === null) return null
  // Words end no line, so a word that reads as the cut block does is not it.
  if (!copied.endsWith('\n')) return { kind: 'text', text: copied }
  return { kind: 'blocks', text: copied, cut: cutAs(copied) }
}

/** What the clipboard holds as blocks; null when it holds no text. */
export async function pastedInput(html: string, plain: string): Promise<PasteInput | null> {
  const own = ownCopy(html, plain)
  if (own !== null) return own
  const body = isBufferCopy(html) ? null : parseUsableHtmlBody(html)
  if (body !== null) {
    try {
      const { htmlToDocument } = await import('@/editor/inline-turndown')
      const text = htmlToDocument(body)
      if (text !== '') return { kind: 'text', text }
    } catch (err) {
      logger.warn('pastedInput', 'HTML conversion failed; pasting its text', undefined, err)
    }
  }
  if (plain.trim() === '') return null
  const text = isBufferCopy(html) ? plain : outsideText(plain)
  // Front matter alone reads as no block; past the first line it is no front matter, so its lines are.
  return { kind: 'text', text: parsePastedText(text).length === 0 ? `\n${text}` : text }
}
