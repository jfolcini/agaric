/**
 * UseQuickCaptureShortcut — OS-level quick-capture chord owner.
 *
 * Extracted from App.tsx so the register/unregister IPC calls can
 * be SEQUENCED. Registers the user-configured chord (default Ctrl+Alt+N
 * on Linux / Windows, Cmd+Option+N on macOS) via
 * `tauri-plugin-global-shortcut`. When the chord fires the handler:
 *   1. Brings the window forward (unminimize + show + setFocus) so the
 *      dialog is visible even if the app was hidden / minimized.
 *   2. Opens `QuickCaptureDialog` via `setQuickCaptureOpen(true)`.
 * *Quick capture* in the tray's menu brings it forward in the same way.
 * Once that dialog closes, a window that was hidden or minimized is so again;
 * one that was only behind others stays, which no system puts back alike.
 *
 * **Sequencing.** `registerGlobalShortcut` / `unregisterGlobalShortcut`
 * are async IPC calls. The previous App.tsx effect fired them without
 * ordering, so a StrictMode / HMR mount-unmount-mount could interleave as
 * register₁ → unregister₁ → register₂ at the JS layer but resolve as
 * unregister₁ (no-op, nothing registered yet) → register₁ → register₂
 * ("already registered" failure) on the backend — leaving the chord dead
 * or double-bound. Every operation now chains onto a hook-lifetime promise
 * (`opChain`) so the OS sees them strictly in mount order. A failed op
 * logs and the chain continues (the `.catch` resolves the link).
 *
 * The window hears the same chord: under Wayland the system hands it to no
 * app, and another app may hold it.
 *
 * Desktop-only: `registerGlobalShortcut` itself short-circuits on mobile.
 */

import { useCallback, useEffect, useRef, useState } from 'react'

import { useTauriEventListener } from '@/hooks/useTauriEventListener'
import { matchesKeys } from '@/lib/keyboard-config/match'
import { logger } from '@/lib/logger'
import { isMobilePlatform, isWebKitGtk } from '@/lib/platform'
import { registerGlobalShortcut, unregisterGlobalShortcut } from '@/lib/platform/global-shortcut'
import {
  acceleratorToKeys,
  loadQuickCaptureShortcut,
  QUICK_CAPTURE_SHORTCUT_STORAGE_KEY,
} from '@/lib/quick-capture-shortcut'

/** Where a window that is not on the screen is put back. */
type Away = 'hide' | 'minimize'

const appWindow = async () => (await import('@tauri-apps/api/window')).getCurrentWindow()

/** Bring the window forward; `null` when it was on the screen already. */
async function bringForward(): Promise<Away | null> {
  const w = await appWindow()
  const isMinimized = await w.isMinimized().catch(() => false)
  const isVisible = await w.isVisible().catch(() => true)
  // Order matters: unminimize before show before setFocus.
  if (isMinimized) {
    await w
      .unminimize()
      .catch((err) => logger.warn('App', 'window operation failed', { op: 'unminimize' }, err))
  }
  await w.show().catch((err) => logger.warn('App', 'window operation failed', { op: 'show' }, err))
  await w
    .setFocus()
    .catch((err) => logger.warn('App', 'window operation failed', { op: 'setFocus' }, err))
  // A Mac calls a minimized window not visible.
  if (isMinimized) return 'minimize'
  return isVisible ? null : 'hide'
}

async function sendAway(how: Away): Promise<void> {
  const w = await appWindow()
  if (how === 'minimize' || !isWebKitGtk()) return w[how]()
  // As `hide_window` in tray.rs: an X11 window manager places a window that comes back as a new
  // one, unless it asks for its place.
  const place = await w.outerPosition()
  await w.hide()
  await w.setPosition(place)
}

export function useQuickCaptureShortcut(
  quickCaptureOpen: boolean,
  setQuickCaptureOpen: (open: boolean) => void,
): void {
  // Lift the chord into state so the registration effect
  // re-runs when SettingsView changes it. Lazy-init from localStorage
  // so we don't read on every render. The storage-event listener
  // below feeds new chords into this state.
  const [quickCaptureChord, setQuickCaptureChord] = useState<string>(loadQuickCaptureShortcut)

  // Hook-lifetime promise chain that serialises every register/unregister
  // IPC call (see module doc). Refs survive StrictMode's
  // mount-unmount-mount of the same fiber, so the chain spans the remount.
  const opChain = useRef<Promise<void>>(Promise.resolve())

  // A promise, because the dialog can close before the window has come forward.
  const cameFrom = useRef<Promise<Away | null> | null>(null)
  useEffect(() => {
    const from = cameFrom.current
    if (quickCaptureOpen || from === null) return
    cameFrom.current = null
    from
      .then((away) => away && sendAway(away))
      .catch((err: unknown) =>
        logger.warn('App', 'window operation failed', { op: 'sendAway' }, err),
      )
  }, [quickCaptureOpen])
  const comeForward = useCallback(() => {
    // Best-effort: the dialog opens all the same, and only the window may stay where it was.
    const from = bringForward().catch((err: unknown) => {
      logger.warn('App', 'quick-capture window focus failed', undefined, err)
      return null
    })
    // Pressed again with the dialog open, it finds the window on the screen.
    cameFrom.current ??= from
  }, [])
  useTauriEventListener<string>('tray', ({ payload }) => {
    // `useTray` opens the dialog.
    if (payload === 'capture') comeForward()
    // Closed to the tray with the dialog open, the window comes back because the user wants it.
    if (payload === 'hide') cameFrom.current = null
  })

  // Storage-event listener that updates the chord state, kept in its
  // own effect so it never tears down between chord-driven re-binds.
  // SettingsView writes the new chord to localStorage and dispatches
  // a synthetic storage event; we re-read and feed it into state.
  useEffect(() => {
    function onStorage(e: StorageEvent) {
      if (e.key !== QUICK_CAPTURE_SHORTCUT_STORAGE_KEY) return
      const next = loadQuickCaptureShortcut()
      setQuickCaptureChord((prev) => (prev === next ? prev : next))
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  useEffect(() => {
    if (isMobilePlatform()) return
    const keys = acceleratorToKeys(quickCaptureChord)
    // The matcher takes ⌃ for ⌘ on a Mac, where ⌘N is another shortcut than ⌃N.
    const isControl = keys.split(' + ').includes('Control')
    function onKeyDown(e: KeyboardEvent) {
      if (e.repeat || (isControl && e.metaKey) || !matchesKeys(e, keys)) return
      e.preventDefault()
      setQuickCaptureOpen(true)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [quickCaptureChord, setQuickCaptureOpen])

  // Register / re-register the global chord whenever it changes.
  // Cleanup unregisters the previous chord before the new one is
  // registered — both ride the sequenced chain, so the OS only ever
  // has one binding at a time.
  useEffect(() => {
    if (quickCaptureChord === '') return
    let active = true
    const accelerator = quickCaptureChord

    const handler = () => {
      comeForward()
      if (active) setQuickCaptureOpen(true)
    }

    opChain.current = opChain.current
      .then(() => registerGlobalShortcut(accelerator, handler))
      .catch((err: unknown) => {
        logger.warn('App', 'failed to register quick-capture global shortcut', { accelerator }, err)
      })

    return () => {
      active = false
      opChain.current = opChain.current
        .then(() => unregisterGlobalShortcut(accelerator))
        .catch((err: unknown) => {
          logger.warn(
            'App',
            'failed to unregister quick-capture global shortcut',
            { accelerator },
            err,
          )
        })
    }
  }, [quickCaptureChord, comeForward, setQuickCaptureOpen])
}
