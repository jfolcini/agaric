import { QueryClientProvider } from '@tanstack/react-query'
import { type ComponentType, StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import { App } from '@/App.tsx'

import '@/index.css'
// Both axes (`opsz` + `wght`): the browser picks Inter's text or display cut
// from the font size on its own (`font-optical-sizing: auto`).
import '@fontsource-variable/inter/opsz.css'
import '@fontsource-variable/inter/opsz-italic.css'
// The other faces of *Note typeface*; a webview reads a file only once text on screen uses it.
import '@fontsource-variable/literata/wght.css'
import '@fontsource-variable/literata/wght-italic.css'
import '@fontsource-variable/atkinson-hyperlegible-next/wght.css'
import '@fontsource-variable/atkinson-hyperlegible-next/wght-italic.css'
// The titles of the Fly agaric look, in both its axes too.
import '@fontsource-variable/bricolage-grotesque/opsz.css'
// The face *Code typeface* offers; code in italic text is italic.
import '@fontsource-variable/jetbrains-mono/wght.css'
import '@fontsource-variable/jetbrains-mono/wght-italic.css'
import { ErrorBoundary } from '@/components/common/ErrorBoundary'
import { TooltipProvider } from '@/components/ui/tooltip'
import { applyCodeFont } from '@/hooks/useCodeFont'
import { FocusModeProvider } from '@/hooks/useFocusMode'
import { prefetchIntegrations } from '@/hooks/useIssueStatus'
import { applyNoteFont } from '@/hooks/useNoteFont'
import { PrimaryFocusProvider } from '@/hooks/usePrimaryFocus'
import { SidePaneProvider } from '@/hooks/useSidePane'
import { applyStoredTheme } from '@/hooks/useTheme'
import { useTooltipDelay } from '@/hooks/useTooltipDelay'
import { withholdBrowserMenu } from '@/lib/browser-menu'
import { carriesFiles, refuseOwnPictures, takeFilesBesideLines } from '@/lib/file-drag'
import { installGtkClipboard } from '@/lib/gtk-clipboard'
import { resolveLocale } from '@/lib/i18n/locales'
// i18next initialises as a side effect of importing this module. Import
// order here does not matter — every module that resolves a string imports
// it too, so its body has run before any of them evaluate.
import { setLocale } from '@/lib/i18n/set-locale'
import { syncPointerAttribute } from '@/lib/input-modality'
import { logFrontend } from '@/lib/ipc-helpers'
import { fillKeyCode } from '@/lib/keyboard-config/match'
import { logger } from '@/lib/logger'
import { setLogBackendSink } from '@/lib/logger-transport'
import { initFrontendObservability } from '@/lib/observability'
import { isWebKitGtk } from '@/lib/platform'
import { PREFERENCES, pruneImageCollapse, readPreference } from '@/lib/preferences'
import { queryClient } from '@/lib/query-client'
import { syncTouchAttribute } from '@/lib/touch'

/**
 * App-level tooltip baseline, user-tunable. One provider here means every
 * surface shares a single hover-delay source of truth instead of each
 * wrapping its own.
 *
 * `main()` below is not a component, so it can't call `useTooltipDelay`
 * itself — this thin wrapper resolves the preference (default `300` ms)
 * and threads it into the provider. Every tooltip inherits it: no surface
 * sets its own `delayDuration`.
 *
 * `skipDelayDuration` tracks the same value, keeping the "move between
 * adjacent tooltips without re-waiting" window consistent with the chosen
 * dwell.
 */
function AppRoot() {
  const { delayMs } = useTooltipDelay()
  return (
    <TooltipProvider delayDuration={delayMs} skipDelayDuration={delayMs}>
      <App />
    </TooltipProvider>
  )
}

// The browser's ResizeObserver loop notice is benign (layout converges next
// frame): debug, which production drops, keeps it out of the user's log and
// off the e2e console-error gate.
const RESIZE_OBSERVER_LOOP_RE =
  /^ResizeObserver loop (completed with undelivered notifications|limit exceeded)/

// Global catch-all: capture uncaught errors and unhandled rejections
// before React mounts, so even early failures are logged persistently.
window.addEventListener('error', (event) => {
  const message = event.message || 'Uncaught error'
  const data = {
    filename: event.filename ?? '',
    lineno: event.lineno ?? 0,
    colno: event.colno ?? 0,
    stack: event.error?.stack ?? '',
  }
  if (RESIZE_OBSERVER_LOOP_RE.test(message)) {
    logger.debug('global', message, data)
    return
  }
  logger.error('global', message, data)
})

window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason
  const message = reason instanceof Error ? reason.message : String(reason ?? 'Unhandled rejection')
  const stack = reason instanceof Error ? reason.stack : undefined
  logger.error('global', message, { stack: stack ?? '' })
})

window.addEventListener('keydown', fillKeyCode, true)

// Development keeps the menu, with its Inspect.
if (import.meta.env.PROD) document.addEventListener('contextmenu', withholdBrowserMenu)

// A file or link dropped where nothing takes it would open in place of the app:
// the webview handles drops itself (`dragDropEnabled` in `tauri.conf.json`).
window.addEventListener('dragover', (event) => {
  if (event.defaultPrevented || !event.dataTransfer) return
  const { types } = event.dataTransfer
  // A text field takes a link as text.
  const isLink =
    types.includes('text/uri-list') &&
    !(event.target as Element).closest('input, textarea, [contenteditable="true"]')
  if (!carriesFiles(event.dataTransfer) && !isLink) return
  event.preventDefault()
  event.dataTransfer.dropEffect = 'none'
})

refuseOwnPictures()
takeFilesBesideLines()
if (isWebKitGtk()) installGtkClipboard()

/** Have the notes' and titles' typefaces at hand, or the first ones are set in another and swap. */
async function loadNoteFaces(): Promise<void> {
  const style = getComputedStyle(document.documentElement)
  const face = `${style.getPropertyValue('--font-title')}, ${style.getPropertyValue('--font-note')}`
  try {
    await document.fonts?.load(`1rem ${face}`)
  } catch (err) {
    logger.warn('main', 'the note typeface did not load', { face }, err)
  }
}

async function main() {
  // Wire the IPC log call into the logger's backend-transport seam.
  // Explicit, and first: nothing but this call keeps frontend warn/error
  // entries reaching the Rust log file.
  setLogBackendSink(logFrontend)

  // Free the quota a v1 `image_collapsed` could have exhausted, before the
  // first preference write of the session rather than whenever a page happens
  // to render an image.
  pruneImageCollapse()

  // Before the first paint, so the `coarse` CSS variant agrees with `useIsTouch`.
  syncTouchAttribute()
  syncPointerAttribute()
  applyStoredTheme()
  applyNoteFont(readPreference(PREFERENCES.noteFont))
  applyCodeFont(readPreference(PREFERENCES.codeFont))

  // When running in a regular browser (not Tauri webview), activate IPC mocks
  // so the UI renders for visual development/debugging.
  //
  // The `import.meta.env.PROD` check lets Vite tree-shake the entire
  // `tauri-mock` chunk out of the *shipped* production bundle (PROD is
  // statically `true` in `vite build`, so the `!PROD` arm folds to `false`
  // and the dynamic import is dropped). The runtime `__TAURI_INTERNALS__`
  // check is retained for the dev/test paths where PROD is `false`.
  //
  // `VITE_E2E`: the Playwright e2e suite runs against a *production* build
  // served by `vite preview`. A prod build sets PROD=`true`, which would
  // tree-shake the mock the suite depends on — so an explicit, build-time
  // `VITE_E2E=1` keeps the mock in that one build. `import.meta.env.VITE_E2E`
  // is statically `undefined` in a normal `npm run build` (the env var is
  // unset), so the OR arm folds to `false` and the shipped bundle is mock-free.
  let Gallery: ComponentType | undefined
  if ((!import.meta.env.PROD || import.meta.env.VITE_E2E) && !window.__TAURI_INTERNALS__) {
    const { setupMock } = await import('@/lib/tauri-mock')
    setupMock()
    // The component gallery, for the UI review tour, in place of the app.
    if (window.location.hash === '#gallery') Gallery = (await import('@/gallery/Gallery')).Gallery
  }

  // Initialise frontend observability (M3b). Off by default — this is a
  // no-op unless explicitly enabled (window.__AGARIC_OTEL__ / VITE_OTEL_FRONTEND),
  // in which case it lazily registers the tracer + installs the invoke
  // trace-context propagation patch. Awaited (after mock setup so the IPC bridge
  // exists) so the patch is in place before the app dispatches its first command.
  //
  // Best-effort: `initFrontendObservability` deliberately re-throws on
  // a transient dynamic-import/chunk-load failure or a throwing patch install
  // (see the comment on that function) so a *subsequent* call can retry. But
  // that means a single opt-in tracing failure must never abort the render —
  // tracing is diagnostic, not render-critical. Catch it here, log via the
  // regular logger, and keep going with tracing simply left uninitialised.
  try {
    await initFrontendObservability()
  } catch (err) {
    logger.warn(
      'main',
      'frontend observability init failed — continuing without tracing',
      undefined,
      err,
    )
  }

  // Resolve the stored language preference and load its catalog
  // BEFORE the first render, so a Spanish user's first paint is Spanish
  // rather than an English frame that swaps a tick later. English is
  // statically bundled, so for the default this awaits an already-resolved
  // promise and costs nothing. `setLocale` handles its own failure (it logs
  // and stays on English) — a locale chunk that won't load must never keep
  // the app from mounting.
  //
  // The preference is read HERE rather than inside `@/lib/i18n`: that module
  // is imported by almost everything, and an edge from it to
  // `@/lib/preferences` puts `useLocalStoragePreference` (and React) in
  // every consumer's graph, including the vitest setup's.
  await Promise.all([
    setLocale(resolveLocale(readPreference(PREFERENCES.language))),
    loadNoteFaces(),
  ])

  // Links read the integrations list from the cache, so it loads once here.
  void prefetchIntegrations()

  const rootEl = document.getElementById('root')
  if (!rootEl) throw new Error('Root element not found')
  createRoot(rootEl).render(
    <StrictMode>
      <ErrorBoundary>
        {/*
         * Single app-root QueryClient provider. The migrated read-path
         * hooks pass this same client explicitly, so the provider is the
         * idiomatic root wiring / Devtools anchor rather than the only way the
         * client is reached. Read-path only — never the op_log write path.
         */}
        <QueryClientProvider client={queryClient}>
          <PrimaryFocusProvider>
            <SidePaneProvider>
              <FocusModeProvider>{Gallery ? <Gallery /> : <AppRoot />}</FocusModeProvider>
            </SidePaneProvider>
          </PrimaryFocusProvider>
        </QueryClientProvider>
      </ErrorBoundary>
    </StrictMode>,
  )
}

// `main()` above is async; invoked bare, any rejection before
// `createRoot(...).render(...)` (a mock-setup import failure in dev/e2e, a
// missing `#root`, or any other pre-mount throw) would abort silently. React
// never mounts in that case, so the root `ErrorBoundary` doesn't exist yet to
// catch anything — the user would be left with a blank window and nothing but a
// console log (the `unhandledrejection` listener above only logs, it doesn't render).
//
// This is the last line of defence: build a minimal static fallback screen
// by hand, with plain DOM APIs only (no React — it may not have loaded, and
// even if it did, nothing has mounted for it to render into). The wording
// mirrors `ErrorBoundary`'s fallback (`src/components/common/ErrorBoundary.tsx`)
// so a pre-mount crash and a post-mount crash look the same to the user.
function renderFatalBootError(error: unknown): void {
  // `String(error)` renders a non-`Error` rejection — a bare IPC `AppError`
  // object, say — as the literal text "[object Object]" on the fatal screen,
  // which tells the user nothing. Read `.message` the way `ErrorBoundary`
  // does, so the two screens keep saying the same thing.
  let message = 'An unexpected error occurred'
  if (error instanceof Error) message = error.message
  else if (typeof error === 'string') message = error
  else if (typeof (error as { message?: unknown } | null)?.message === 'string')
    message = (error as { message: string }).message
  logger.error('main', 'Fatal error before the app could render', {
    stack: error instanceof Error ? (error.stack ?? '') : '',
  })

  const container = document.getElementById('root') ?? document.body
  container.innerHTML = ''

  const wrapper = document.createElement('div')
  wrapper.setAttribute(
    'style',
    'display:flex;min-height:100vh;flex-direction:column;align-items:center;justify-content:center;gap:1rem;font-family:system-ui,sans-serif;padding:2rem;text-align:center;',
  )

  const panel = document.createElement('div')
  panel.setAttribute('role', 'alert')
  panel.setAttribute(
    'style',
    'display:flex;flex-direction:column;align-items:center;gap:0.75rem;border:1px solid #e5484d;border-radius:0.5rem;padding:2rem;max-width:28rem;',
  )

  const heading = document.createElement('h2')
  heading.textContent = 'Something went wrong'
  heading.setAttribute('style', 'font-size:1.125rem;font-weight:600;margin:0;')

  const description = document.createElement('p')
  description.textContent = message
  description.setAttribute('style', 'font-size:0.875rem;color:#666;margin:0;max-width:24rem;')

  const reloadButton = document.createElement('button')
  reloadButton.type = 'button'
  reloadButton.textContent = 'Reload'
  reloadButton.setAttribute(
    'style',
    'padding:0.5rem 1rem;border:1px solid currentColor;border-radius:0.375rem;background:transparent;cursor:pointer;font:inherit;',
  )
  reloadButton.addEventListener('click', () => window.location.reload())

  panel.append(heading, description, reloadButton)
  wrapper.append(panel)
  container.append(wrapper)
}

/**
 * The bootstrap, already running and already handling its own failure.
 *
 * Exported for the tests alone, which import this module for its side effect
 * and otherwise have nothing to await: they polled the DOM for the fallback
 * screen instead, and that poll is a timeout waiting to happen on a loaded CI
 * shard — it reported "expected null not to be null", which says nothing about
 * what actually stalled. Awaiting this settles when the boot does, whatever it
 * did. Inert in the app: the promise is created and `.catch`ed either way.
 */
export const bootstrap: Promise<void> = main().catch(renderFatalBootError)
