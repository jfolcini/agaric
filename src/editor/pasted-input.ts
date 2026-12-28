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

import type { PasteInput } from '@/lib/bindings'
import { plainCopySource } from '@/lib/clipboard'
import { logger } from '@/lib/logger'

export const COPIED_BLOCKS_ATTRIBUTE = 'data-agaric-blocks'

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
export function parseUsableHtmlBody(html: string): ParentNode | null {
  if (typeof DOMParser === 'undefined') return null
  const { body } = new DOMParser().parseFromString(html, 'text/html')
  if (body.querySelector('*') === null) return null
  if (body.textContent.trim().length === 0) return null
  return body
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

/** The blocks last cut, and the text the cut put on the clipboard. */
let lastCut: { ids: string[]; text: string } | null = null

/** `text` as any clipboard gives it back: one kind of line break, none at the end. */
function clipboardForm(text: string): string {
  return text.replace(/\r\n?/g, '\n').trimEnd()
}

/** `ids`, in document order and none under another, were cut with `text` as their copy. */
export function rememberCut(ids: string[], text: string): void {
  lastCut = ids.length === 0 ? null : { ids, text: clipboardForm(text) }
}

/**
 * What a copy made in Agaric holds: blocks, or the Markdown of words within one
 * as text. Null for a clipboard from elsewhere.
 */
export function ownCopy(html: string, plain: string): PasteInput | null {
  const copied = copiedDocumentText(html, plain)
  const isCut = [copied, plain].some((t) => t !== null && clipboardForm(t) === lastCut?.text)
  if (isCut || copied?.endsWith('\n')) {
    return { kind: 'blocks', text: copied ?? plain, cut: isCut && lastCut ? lastCut.ids : [] }
  }
  return copied === null ? null : { kind: 'text', text: copied }
}

/**
 * The last paste that ended in a block nested under another it made: what was pasted, that last
 * block, where the caret is left, and the block at the paste's own level it is under.
 */
let lastNested: { text: string; last: string; top: string } | null = null

/** `text` was pasted as blocks, the last of them `last` in the outline of `top`. */
export function rememberPaste(text: string, last: string, top: string): void {
  lastNested = last === top ? null : { text, last, top }
}

/**
 * The block to paste `text` below, with the caret at the end of `blockId`, where that is not
 * `blockId`: the same paste again goes after the last one, not into it.
 */
export function pasteAgainBelow(text: string, blockId: string): string | null {
  return lastNested?.last === blockId && lastNested.text === text ? lastNested.top : null
}

/** `body` as Document text; the converter is loaded on first use. */
export async function htmlToDocument(body: ParentNode): Promise<string> {
  const [{ createInlineTurndown }, outline] = await Promise.all([
    import('@/editor/inline-turndown'),
    import('@/editor/html-to-blocks'),
  ])
  return outline.outlineToDocument(outline.htmlBodyToOutline(body, createInlineTurndown().inline))
}

/** What the clipboard holds as blocks; null when it holds no text. */
export async function pastedInput(html: string, plain: string): Promise<PasteInput | null> {
  const own = ownCopy(html, plain)
  if (own !== null) return own
  const body = parseUsableHtmlBody(html)
  if (body !== null) {
    try {
      const text = await htmlToDocument(body)
      if (text !== '') return { kind: 'text', text }
    } catch (err) {
      logger.warn('pastedInput', 'HTML conversion failed; pasting its text', undefined, err)
    }
  }
  return plain.trim() === '' ? null : { kind: 'text', text: plain }
}
