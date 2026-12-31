/**
 * useAndroidBackButton — bridge the Android system back button/gesture
 * into the in-app back-chain.
 *
 * Mechanism: Tauri 2's built-in Android `AppPlugin`
 * (`tauri-2.x/mobile/android/src/main/java/app/tauri/AppPlugin.kt`)
 * registers an `OnBackPressedCallback`. By default it routes back
 * presses through WebView history (`canGoBack()` — always false here,
 * the SPA never pushes history, see `url-state.ts`), so the FIRST press
 * falls through to the activity's default `onBackPressed()`, which sends a
 * launcher root to the background (Android 11 finishes it). BUT: as soon as
 * JS registers a plugin listener
 * for the `back-button` event (`addPluginListener('app', 'back-button')`
 * → `plugin:app|register_listener`, allowed by `core:app:default` ⊂
 * `core:default` in `src-tauri/capabilities/default.json`), the Kotlin
 * side forwards EVERY back press to JS instead — full app control, no
 * History-API sentinel hacks.
 *
 * Per press we walk the priority chain (`runBackChain`):
 *
 *   1. overlay open → close topmost overlay (`overlayBackHandler`)
 *   2. zoomed journal-day BlockTree → zoom out one level (registered by
 *      `useBlockZoom` at `BACK_PRIORITY_ZOOM` while zoomed; a page's zoom
 *      is a history step, walked in step 4); selected blocks,
 *      rows or a graph node → the selection ends (`BlockTree`,
 *      `BatchActionToolbar`, `GraphView`, same band); *Edit as Markdown* →
 *      the page (`PageSourceEditor`, same band); a Settings
 *      section on a phone → the section list (`SettingsView`, same band)
 *   3. Focus mode on → leave it (`FocusModeProvider`), unless the history's
 *      last step is the page's zoom
 *   4. in-app history → the header's Back history; with none left (a fresh
 *      launch), page-stack `goBack()` / leave the editor for the view its
 *      stack was opened from / non-root view → journal
 *      (`navigationBackHandler`)
 *   5. nothing handled (true root: journal view, no zoom, no overlay) →
 *      the app goes to the background and keeps running:
 *      `AgaricBackBridge.moveTaskToBack()`, bound by `MainActivity.kt`.
 *      Tauri has no call for this, and its `exit(0)` ends the process, so
 *      a launch during the seconds that takes showed the app for a moment
 *      and then closed it.
 *
 * Desktop / browser dev: the effect bails before touching any Tauri API
 * unless we're on Android inside a Tauri WebView — desktop behavior is
 * 100% unchanged.
 */

import { addPluginListener, type PluginListener } from '@tauri-apps/api/core'
import { useEffect } from 'react'

import {
  BACK_PRIORITY_NAVIGATION,
  BACK_PRIORITY_OVERLAY,
  registerBackHandler,
  runBackChain,
} from '@/lib/back-chain'
import { logger } from '@/lib/logger'
import { isAndroid } from '@/lib/platform'
import { navigationBackHandler, overlayBackHandler } from '@/stores/back-handlers'

declare global {
  interface Window {
    /** Bound by `MainActivity.kt`; present only inside the Android wry webview. */
    AgaricBackBridge?: { moveTaskToBack: () => void }
  }
}

export function useAndroidBackButton(): void {
  useEffect(() => {
    if (!isAndroid()) return
    if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) return

    const unregisterOverlay = registerBackHandler(overlayBackHandler, BACK_PRIORITY_OVERLAY)
    const unregisterNavigation = registerBackHandler(
      navigationBackHandler,
      BACK_PRIORITY_NAVIGATION,
    )

    // `addPluginListener` is async; the effect cleanup can run before the
    // registration resolves (StrictMode double-mount, fast unmount). Track
    // disposal so the late-resolving listener unregisters itself instead
    // of leaking a Kotlin-side channel that would keep swallowing presses.
    let disposed = false
    let listener: PluginListener | null = null

    addPluginListener('app', 'back-button', () => {
      if (runBackChain()) return
      // True root.
      window.AgaricBackBridge?.moveTaskToBack()
    })
      .then((l) => {
        if (disposed) {
          void l.unregister()
          return
        }
        listener = l
      })
      .catch((err: unknown) => {
        logger.warn('android-back', 'failed to register back-button listener', undefined, err)
      })

    return () => {
      disposed = true
      unregisterOverlay()
      unregisterNavigation()
      if (listener !== null) {
        void listener.unregister()
        listener = null
      }
    }
  }, [])
}
