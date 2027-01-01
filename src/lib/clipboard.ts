import { logger } from '@/lib/logger'
import { readAndroidClipboard, readAndroidClipboardHtml } from '@/lib/platform/android-share-bridge'

/** A copy as the clipboard holds it (`src/editor/block-clipboard.ts`). */
export interface CopiedForms {
  /** What Agaric reads back: carried in `html`, and remembered for a reader that gets only `text`. */
  documentText: string
  html: string
  text: string
}

/** Our last copy. `plainOnly`: the system took no HTML, so a paste has only its text. */
let lastCopy: (CopiedForms & { plainOnly: boolean }) | null = null

/** Remember a copy put on the clipboard, by {@link writeCopy} or a `copy` event. */
export function rememberCopy(copy: CopiedForms, plainOnly = false): void {
  lastCopy = { ...copy, plainOnly }
}

/** Our last copy, null where the clipboard was written as text since, other than by *Copy as*. */
export const lastCopied = (): CopiedForms | null => lastCopy

const sameText = (a: string, b: string): boolean =>
  a.replaceAll('\r\n', '\n').trimEnd() === b.replaceAll('\r\n', '\n').trimEnd()

/**
 * The Document text of our last copy where `text`, a paste's only form, is
 * that copy's and the system took no HTML of it; else null.
 */
export function plainCopySource(text: string): string | null {
  return lastCopy?.plainOnly && sameText(lastCopy.text, text) ? lastCopy.documentText : null
}

/**
 * Write text to the system clipboard.
 *
 * Uses Tauri clipboard plugin when available (desktop + Android),
 * falls back to navigator.clipboard.writeText for browser dev mode.
 *
 * If the Tauri plugin import or call fails (e.g., running in a plain
 * browser without `__TAURI_INTERNALS__`), we log a warning and degrade
 * to the Web Clipboard API. Any rejection from the navigator path is
 * propagated to the caller so existing UI can surface a "copy failed"
 * toast unchanged.
 */
export async function writeText(text: string): Promise<void> {
  // This text may be the last copy's with its formatting left out on purpose.
  lastCopy = null
  try {
    const { writeText: pluginWriteText } = await import('@tauri-apps/plugin-clipboard-manager')
    await pluginWriteText(text)
  } catch (err) {
    logger.warn('clipboard', 'plugin unavailable, falling back to navigator', undefined, err)
    await navigator.clipboard.writeText(text)
  }
}

/**
 * Write a copy's HTML and plain text. The plugin writes HTML on desktop only,
 * so elsewhere the web view's own clipboard does, and where that refuses too
 * the plain text goes alone.
 */
export async function writeCopy(copy: CopiedForms): Promise<void> {
  const { html, text } = copy
  let plainOnly = false
  try {
    const { writeHtml } = await import('@tauri-apps/plugin-clipboard-manager')
    await writeHtml(html, text)
  } catch {
    try {
      const form = (type: string, body: string) => ({ [type]: new Blob([body], { type }) })
      await navigator.clipboard.write([
        new ClipboardItem({ ...form('text/html', html), ...form('text/plain', text) }),
      ])
    } catch (err) {
      logger.warn('clipboard', 'no HTML on this clipboard; copying plain text', undefined, err)
      await writeText(text)
      plainOnly = true
    }
  }
  rememberCopy(copy, plainOnly)
}

/**
 * Read text from the system clipboard.
 *
 * Mirror of {@link writeText}: prefers the Tauri clipboard plugin, on desktop
 * only ({@link readAndroidClipboard}), and degrades to
 * `navigator.clipboard.readText` in browser dev mode.
 * Any rejection from the navigator path is propagated to the caller (block
 * paste surfaces a "paste failed" notice rather than silently doing nothing).
 */
export async function readPlainText(): Promise<string> {
  const onAndroid = readAndroidClipboard()
  if (onAndroid !== null) return onAndroid
  try {
    const { readText: pluginReadText } = await import('@tauri-apps/plugin-clipboard-manager')
    return await pluginReadText()
  } catch (err) {
    // The desktop plugin's answer for a clipboard that holds no text.
    // content-regex-allow: the plugin gives no code, only arboard's fixed sentence, never user prose
    if (String(err).includes('the clipboard is empty')) return ''
    logger.warn('clipboard', 'plugin unavailable, falling back to navigator', undefined, err)
    return await navigator.clipboard.readText()
  }
}

/**
 * {@link readPlainText} for a paste of blocks: the plugin reads no HTML, so our
 * own last copy, told by its text, reads as the Document text it was made from.
 * A paste event does see the HTML: text without it is another program's, unless
 * the system took none of ours ({@link plainCopySource}).
 */
export async function readText(): Promise<string> {
  const text = await readPlainText()
  return lastCopy !== null && sameText(lastCopy.text, text) ? lastCopy.documentText : text
}

/**
 * What an on-screen keyboard pastes from its own clipboard; null for anything else it puts in the
 * text. It sends all of it as typed text, without the HTML it may have been copied with, which the
 * system's clipboard still has unless something was copied since. Only a line break beside other
 * text tells a paste: a typed or swiped word and a correction have none, Enter sends a break alone,
 * and what is dictated is a composition.
 */
export function keyboardPaste({ inputType, data, isComposing }: InputEvent): DataTransfer | null {
  if (inputType !== 'insertText' || isComposing || data === null) return null
  if (!/[\r\n]/.test(data) || data.trim() === '') return null
  const pasted = new DataTransfer()
  pasted.setData('text/plain', data)
  const copied = readAndroidClipboard()
  const html = copied !== null && sameText(copied, data) ? readAndroidClipboardHtml() : null
  if (html !== null) pasted.setData('text/html', html)
  return pasted
}
