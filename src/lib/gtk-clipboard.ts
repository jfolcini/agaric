/**
 * What WebKitGTK, the webview on Linux, keeps from the page. The files another program copied or
 * drags here come as addresses, or as nothing at all, and the paste event of a middle click holds
 * the clipboard in place of the text selected last. The backend reads both. Such an event is
 * stopped at the window and sent again with what was read, as every other webview gives it, so the
 * editors and the page's title need to know nothing of it.
 *
 * It leaves the page two things more: a middle click on a line at rest, which is no text field and
 * hears no paste, and Ctrl+Z in a text field that is not an editor of ours.
 *
 * A drag from another program is tried by hand: the real-app lane has no program to drag from.
 */

import { unwrap } from '@/lib/app-error'
import { commands, type OutsideFile } from '@/lib/bindings'
import { carriesFiles } from '@/lib/file-drag'
import { base64ToBytes, guessMimeType, isAttachmentAllowed } from '@/lib/file-utils'
import { t } from '@/lib/i18n'
import { isEditableTarget } from '@/lib/keyboard-config'
import { chordKey } from '@/lib/keyboard-config/match'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { reportIpcError } from '@/lib/report-ipc-error'

/** `files` as a paste or a drop holds them; those the backend gave no bytes of are refused here. */
function holding(files: OutsideFile[]): DataTransfer {
  const data = new DataTransfer()
  for (const { name, size_bytes, bytes } of files) {
    if (bytes === null) {
      const refused = isAttachmentAllowed(name, guessMimeType(name), size_bytes)
      if (refused.ok) notify.error(t('blockTree.attachFileFailed'))
      else notify.error(t(refused.reason, refused.i18nContext))
      continue
    }
    data.items.add(new File([base64ToBytes(bytes)], name, { type: guessMimeType(name) }))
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

function send(event: ClipboardEvent | DragEvent, target: Element): void {
  // The block may have been drawn anew while the backend read.
  if (!target.isConnected) {
    logger.warn('gtkClipboard', 'what took it is gone', { type: event.type })
    const data = 'clipboardData' in event ? event.clipboardData : event.dataTransfer
    if (data !== null && data.files.length > 0) notify.error(t('blockTree.attachFileFailed'))
    return
  }
  sent.add(event)
  target.dispatchEvent(event)
}

function sendPaste(clipboardData: DataTransfer, target: Element): void {
  send(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }), target)
}

/** The text selected last, or `''`. */
async function readSelection(): Promise<string> {
  try {
    return unwrap(await commands.readPrimarySelection())
  } catch (err) {
    logger.warn('gtkClipboard', 'reading the selection failed', undefined, err)
    return ''
  }
}

/** Paste the text selected last. */
async function pasteSelection(target: Element): Promise<void> {
  const text = await readSelection()
  if (text !== '') sendPaste(holdingText(text), target)
}

/** Open the line at rest a middle click at `clientX, clientY` is on, and paste there. */
async function pasteIntoLine(line: Element, { clientX, clientY }: MouseEvent): Promise<void> {
  const text = await readSelection()
  if (text === '') return
  // The click below would open the line on words selected in it, for the paste to replace.
  getSelection()?.removeAllRanges()
  const over = new AbortController()
  const once = { capture: true, signal: over.signal }
  window.addEventListener('keydown', () => over.abort(), once)
  window.addEventListener('mousedown', () => over.abort(), once)
  window.addEventListener(
    'focusin',
    ({ target }) => {
      if (!(target instanceof Element) || !target.matches('.ProseMirror')) return
      over.abort()
      // The caret goes to where the click was after the focus.
      setTimeout(() => sendPaste(holdingText(text), target))
    },
    once,
  )
  const init = { bubbles: true, cancelable: true, clientX, clientY }
  line.dispatchEvent(new MouseEvent('click', init))
}

/** The line at rest under a press on `target`: none on a link or a button in it, nor on a query. */
function lineAtRest(target: EventTarget | null): Element | null {
  if (!(target instanceof Element)) return null
  const line = target.closest('.block-static, a, button, input, [tabindex]')
  return line?.matches('.block-static.cursor-text') === true ? line : null
}

/** What the keys do to the text of a field, as in every other webview. */
function historyCommand(e: KeyboardEvent): 'undo' | 'redo' | null {
  if (!e.ctrlKey || e.altKey || e.metaKey) return null
  const key = chordKey(e).toLowerCase()
  if (key === 'z') return e.shiftKey ? 'redo' : 'undo'
  return key === 'y' && !e.shiftKey ? 'redo' : null
}

/** Paste the files copied in another program, or `text` when none are. */
async function pasteFilesOr(text: string, target: Element): Promise<void> {
  try {
    const files = unwrap(await commands.readOutsideFiles(false))
    // The page's title takes no files, so it has none to refuse.
    if (files.length > 0 && target.closest('.page-header') !== null) return
    const data = files.length === 0 ? holdingText(text) : holding(files)
    if (data.types.length > 0) sendPaste(data, target)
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
  let asText = false
  const stopped = new AbortController()
  const ahead = { capture: true, signal: stopped.signal }
  window.addEventListener(
    'mousedown',
    (e) => {
      middlePress = e.button === 1
      asText = false
    },
    ahead,
  )
  window.addEventListener(
    'mouseup',
    (e) => {
      const line = e.button === 1 && middlePress ? lineAtRest(e.target) : null
      if (line !== null) void pasteIntoLine(line, e)
    },
    ahead,
  )
  // Behind the page, whose own keys come first.
  window.addEventListener(
    'keydown',
    (e) => {
      const { target } = e
      const command = historyCommand(e)
      if (command === null || e.defaultPrevented || !(target instanceof Element)) return
      if (!isEditableTarget(target) || target.matches('.ProseMirror')) return
      e.preventDefault()
      // oxlint-disable-next-line typescript/no-deprecated -- the only way to the webview's own undo
      document.execCommand(command)
    },
    { signal: stopped.signal },
  )
  window.addEventListener(
    'keydown',
    (e) => {
      middlePress = false
      // Ctrl+Shift+V, which page mode knows by the Shift that is up again by the time the backend answers.
      asText = e.shiftKey && e.key !== 'Insert'
    },
    ahead,
  )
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
      } else if (!asText && mayHoldFiles(clipboardData)) {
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
