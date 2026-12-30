import { emit } from '@tauri-apps/api/event'

import { logger } from '@/lib/logger'
import { isMobilePlatform } from '@/lib/platform'
import { resolveToRgb } from '@/lib/platform/android-theme-bridge'

// ---------------------------------------------------------------------------
// Window title — visual-identity surface
// ---------------------------------------------------------------------------
//
// Wrapper around `@tauri-apps/api/window`'s
// `getCurrentWindow().setTitle(title)`. Used by the App-level effect
// that runs on every space change to re-stamp the OS window title as
// `"<SpaceName> · Agaric"` so the user gets a glance-able cue from the
// taskbar, the OS notification centre, and the macOS window menu.
//
// No-op fallback for non-Tauri runtimes (vitest jsdom, storybook,
// plain-browser dev sessions) so callers don't need to gate every
// `setWindowTitle(...)` call on `__TAURI_INTERNALS__` themselves. The
// dynamic import + try/catch matches the `getCurrentDeepLink` /
// `enableAutostart` pattern.

/**
 * Set the OS window title to `title`. No-op when the Tauri window
 * plugin is unavailable (jsdom, storybook, browser dev fallback).
 *
 * Failures are logged at warn level via the shared logger and
 * swallowed — a stale window title is not user-fatal and the next
 * space switch will retry.
 */
export async function setWindowTitle(title: string): Promise<void> {
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window')
    await getCurrentWindow().setTitle(title)
  } catch (err) {
    logger.warn('window', 'setTitle() failed or window plugin unavailable', { title }, err)
  }
}

// One shared import, so two quick zoom steps resume in the order they were
// made; separate `import()` calls can resolve out of order and leave the
// webview at the older level.
let webviewApi: Promise<typeof import('@tauri-apps/api/webview')> | undefined

/**
 * Set the webview's page zoom, where `1` is 100%. Page zoom reflows the
 * layout to the narrower width, as a browser's Ctrl+= does. Desktop only: Tauri
 * registers `set_webview_zoom` behind `#[cfg(desktop)]`, so mobile never calls it.
 * A failure is logged; the zoom just stays where it was.
 */
export async function setWebviewZoom(factor: number): Promise<void> {
  if (isMobilePlatform()) return
  try {
    webviewApi ??= import('@tauri-apps/api/webview')
    const { getCurrentWebview } = await webviewApi
    await getCurrentWebview().setZoom(factor)
  } catch (err) {
    logger.warn('window', 'setZoom() failed or webview API unavailable', { factor }, err)
  }
}

/** The background last told, which every component that reads the theme asks to tell again. */
let toldBackground = ''

/**
 * Tell the backend the page's background, for the next start's window before its page is there
 * (`window_start.rs`).
 */
export function rememberWindowBackground(): void {
  if (isMobilePlatform()) return
  const rgb = resolveToRgb(getComputedStyle(document.body).backgroundColor)
  if (!rgb) return
  const background = `${rgb.r},${rgb.g},${rgb.b}`
  if (background === toldBackground) return
  toldBackground = background
  emit('window-background', [rgb.r, rgb.g, rgb.b]).catch((err: unknown) => {
    logger.warn('window', 'reporting the background failed', undefined, err)
  })
}

/** End the app as the tray icon's *Quit* does, once everything typed is saved (`tray.rs`). */
export function quitApp(): void {
  emit('tray-quit').catch((err: unknown) => {
    logger.warn('window', 'asking the app to quit failed', undefined, err)
  })
}
