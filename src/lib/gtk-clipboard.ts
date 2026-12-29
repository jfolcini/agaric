/**
 * What WebKitGTK, the webview on Linux, keeps from the page. The files another program copied or
 * drags here come as addresses, or as nothing at all, and the paste event of a middle click holds
 * the clipboard in place of the text selected last. The backend reads both. Such an event is
 * stopped at the window and sent again with what was read, as every other webview gives it, so the
 * editors and the page's title need to know nothing of it.
 */

import { unwrap } from '@/lib/app-error'
import { commands, type OutsideFile } from '@/lib/bindings'
import { carriesFiles } from '@/lib/file-drag'
import { guessMimeType, isAttachmentAllowed } from '@/lib/file-utils'
import { t } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { reportIpcError } from '@/lib/report-ipc-error'

/** `files` as a paste or a drop holds them; one too large to attach is refused here, unread. */
function holding(files: OutsideFile[]): DataTransfer {
  const data = new DataTransfer()
  for (const { name, size_bytes, bytes } of files) {
    if (bytes === null) {
      const refused = isAttachmentAllowed(guessMimeType(name), size_bytes)
      if (!refused.ok) notify.error(t(refused.reason, refused.i18nContext))
      continue
    }
    const read = Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))
    data.items.add(new File([read], name, { type: guessMimeType(name) }))
  }
  return data
}

function holdingText(text: string): DataTransfer {
  const data = new DataTransfer()
  data.setData('text/plain', text)
  return data
}

/** The events sent again, which go through. */
const sent = new WeakSet<Event>()

/** Stop `event` before the page hears it. */
function stop(event: Event): void {
  event.preventDefault()
  event.stopImmediatePropagation()
}

function send(event: Event, target: Element): void {
  // The block may have been drawn anew while the backend read.
  if (!target.isConnected) {
    logger.warn('gtkClipboard', 'what took it is gone', { type: event.type })
    return
  }
  sent.add(event)
  target.dispatchEvent(event)
}

function sendPaste(clipboardData: DataTransfer, target: Element): void {
  send(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }), target)
}

/** Paste the text selected last. */
async function pasteSelection(target: Element): Promise<void> {
  try {
    const text = unwrap(await commands.readPrimarySelection())
    if (text !== '') sendPaste(holdingText(text), target)
  } catch (err) {
    logger.warn('gtkClipboard', 'reading the selection failed', undefined, err)
  }
}

/** Paste the files copied in another program, or `text` when none are. */
async function pasteFilesOr(text: string, target: Element): Promise<void> {
  try {
    const files = unwrap(await commands.readOutsideFiles(false))
    if (files.length === 0) sendPaste(holdingText(text), target)
    else sendPaste(holding(files), target)
  } catch (err) {
    reportIpcError('gtkClipboard', 'blockTree.attachFileFailed', err, t)
  }
}

async function dropFiles({ clientX, clientY }: DragEvent, target: Element): Promise<void> {
  try {
    const dataTransfer = holding(unwrap(await commands.readOutsideFiles(true)))
    if (dataTransfer.files.length === 0) return
    const init = { bubbles: true, cancelable: true, clientX, clientY, dataTransfer }
    send(new DragEvent('drop', init), target)
  } catch (err) {
    reportIpcError('gtkClipboard', 'blockTree.attachFileFailed', err, t)
  }
}

/** Whether a paste may be of files: their addresses are kept from the page, or are its text. */
function mayHoldFiles(data: DataTransfer): boolean {
  if (data.files.length > 0 || data.getData('text/html') !== '') return false
  return data.types.includes('text/uri-list') || /^(file:\/\/|\/)/.test(data.getData('text/plain'))
}

/** Listen on the window, ahead of the editors; returns what stops it. */
export function installGtkClipboard(): () => void {
  let middlePress = false
  const stopped = new AbortController()
  const ahead = { capture: true, signal: stopped.signal }
  window.addEventListener('mousedown', (e) => void (middlePress = e.button === 1), ahead)
  window.addEventListener('keydown', () => void (middlePress = false), ahead)
  window.addEventListener(
    'paste',
    (e) => {
      const { target, clipboardData } = e
      if (sent.has(e) || clipboardData === null || !(target instanceof Element)) return
      // A text field pastes on its own, and the right text.
      if (target.closest('input, textarea') !== null) return
      if (middlePress) {
        middlePress = false
        stop(e)
        void pasteSelection(target)
      } else if (mayHoldFiles(clipboardData)) {
        stop(e)
        void pasteFilesOr(clipboardData.getData('text/plain'), target)
      }
    },
    ahead,
  )
  window.addEventListener(
    'drop',
    (e) => {
      const { target, dataTransfer } = e
      if (sent.has(e) || dataTransfer === null || !(target instanceof Element)) return
      if (!carriesFiles(dataTransfer) || dataTransfer.files.length > 0) return
      stop(e)
      void dropFiles(e, target)
    },
    ahead,
  )
  return () => stopped.abort()
}
