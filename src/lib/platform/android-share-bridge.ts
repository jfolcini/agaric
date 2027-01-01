/**
 * Native <-> web hand-over of what another Android app, or a shortcut behind
 * Agaric's icon, asked the app to open.
 *
 * `MainActivity` keeps the text of a `text/plain` `ACTION_SEND` or
 * `ACTION_PROCESS_TEXT` intent, or the action of a shortcut's, and exposes them
 * through `AgaricShareBridge`, an object bound to the webview with
 * `addJavascriptInterface` as `AgaricThemeBridge` is. The web layer pulls them:
 * the activity cannot push them into the document, because an intent that
 * starts the app arrives before the document has loaded.
 *
 * The shortcuts' names go the other way: their language is the one chosen in
 * Agaric, which only the web layer knows. So does text *Share…* gives to another
 * app. The clipboard's text is here too, for want of a way to it in the web view.
 */

import { logger } from '@/lib/logger'

export interface AndroidShareBridge {
  /** The shared text, or `null`; reading it clears it on the native side. */
  takePendingText: () => string | null
  /** The action of the shortcut that opened the app, or `null`; reading it clears it. */
  takePendingAction: () => string | null
  setShortcutLabels: (capture: string, today: string, search: string) => void
  showKeyboard: () => void
  /** The clipboard's text. Where it holds none, Kotlin's `null`, which the web view gives as `undefined`. */
  readClipboard: () => string | undefined
  /** The HTML beside that text, where it was copied with some. */
  readClipboardHtml: () => string | undefined
  /** Offers `text` to the other apps; a mail takes `title` as its subject. */
  shareText: (title: string, text: string) => void
}

declare global {
  interface Window {
    /** Present only inside the Android wry webview; see module doc. */
    AgaricShareBridge?: AndroidShareBridge
  }
}

/** What `call` returns, or `null` off Android and when the bridge throws. */
function callBridge<T>(failure: string, call: (bridge: AndroidShareBridge) => T): T | null {
  const bridge = window.AgaricShareBridge
  if (bridge == null) return null
  try {
    return call(bridge)
  } catch (err) {
    logger.warn('share', failure, undefined, err)
    return null
  }
}

/**
 * The text another app shared, once: a second call returns `null` until the
 * next share.
 */
export function takePendingSharedText(): string | null {
  return (
    callBridge('reading the text shared from another app failed', (b) => b.takePendingText()) ||
    null
  )
}

/** The action of the shortcut that opened the app, once, as `takePendingSharedText`. */
export function takePendingShortcut(): string | null {
  return callBridge('reading the shortcut that started the app failed', (b) =>
    b.takePendingAction(),
  )
}

/** Put the shortcuts behind the app's icon, or rename them. */
export function setShortcutLabels(capture: string, today: string, search: string): void {
  callBridge("naming the icon's shortcuts failed", (b) =>
    b.setShortcutLabels(capture, today, search),
  )
}

/**
 * Open Android's on-screen keyboard for the focused field. Chromium opens it by
 * itself only once the page has been touched, and *New note* or *Search* behind
 * the icon can start the app right into a field.
 */
export function showKeyboard(): void {
  callBridge('opening the keyboard failed', (b) => b.showKeyboard())
}

/**
 * The text on Android's clipboard, or `null` where it has none and off Android. The clipboard plugin
 * refuses a clip that has HTML there, our own copies and a browser's, and the
 * web view may not read the clipboard at all.
 */
export function readAndroidClipboard(): string | null {
  return callBridge('reading the clipboard failed', (b) => b.readClipboard()) ?? null
}

/** The HTML on Android's clipboard, or `null` where it has none and off Android. */
export function readAndroidClipboardHtml(): string | null {
  return callBridge("reading the clipboard's HTML failed", (b) => b.readClipboardHtml()) ?? null
}

/** Open Android's list of apps to share `text` with. Whether it did. */
export function shareText(title: string, text: string): boolean {
  const shared = callBridge('sharing text with another app failed', (b) => {
    b.shareText(title, text)
    return true
  })
  return shared === true
}
