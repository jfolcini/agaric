/**
 * useTheme — custom hook for theme preference management.
 *
 * Reads initial theme from localStorage ('theme-preference'). Supported values:
 *   - 'light', 'dark', 'auto' (classic)
 * 'solarized-light', 'solarized-dark', 'dracula', 'one-dark-pro'
 *
 * Default: 'auto'. When 'auto': respects `window.matchMedia('(prefers-color-scheme: dark)')`
 * and listens for changes.
 *
 * The resolved theme maps to a set of CSS classes on `document.documentElement`:
 *   - light                → (no class)
 *   - dark                 → `.dark`
 *   - solarized-light      → `.theme-solarized-light`
 *   - solarized-dark       → `.dark .theme-solarized-dark`
 *   - dracula              → `.dark .theme-dracula`
 *   - one-dark-pro         → `.dark .theme-one-dark-pro`
 *
 * Light and Dark come in a look (`useLook`), set as `data-look`; every other theme
 * is `plain`.
 *
 * Adding `.dark` in addition to the theme class ensures any dark-mode-specific
 * styles (e.g. `color-scheme: dark`) still apply to the new dark variants
 * without duplication.
 *
 * Returns `{ theme, isDark, look, setTheme }`; `setTheme(value)` sets a specific
 * theme directly (used by the Settings cards, one per option).
 * `cycleThemePreference` (the palette's `toggle-theme` command) goes between the
 * last light and the last dark theme that was picked; where that is Light, Dark or
 * none, through `auto → dark → light` with smart skip (avoids visual no-ops).
 *
 * The preference lives in a MODULE-LEVEL store (localStorage as the
 * source of truth + a shared listener set), consumed via
 * `useSyncExternalStore`. The hook is mounted twice (App.tsx for the
 * Toaster, AppearanceTab for the theme cards); the
 * previous per-instance `useState` meant a Settings choice never reached
 * App's instance, so (a) the sidebar tooltip/icon went stale, (b) the
 * toggle cycled from the OLD value and persisted it over the Settings
 * choice, and (c) an OS `prefers-color-scheme` flip re-applied the stale
 * instance's documentElement classes over the user's explicit choice.
 *
 * On Android, `MainActivity.kt` no longer paints its own background
 * behind the status/navigation bars (#4426 insets the webview out of that
 * strip), so it falls back to native unless told otherwise. The class-apply
 * effect below also pushes the newly-resolved theme's background colour to
 * native via `pushThemeBackgroundToNative` (see
 * `src/lib/platform/android-theme-bridge.ts`), on every change of resolved
 * theme or look — including a live OS switch while the preference is `'auto'` — not
 * only once at activity creation. A no-op off Android.
 */

import { useCallback, useEffect, useSyncExternalStore } from 'react'

import { readLook, useLook } from '@/hooks/useLook'
import { pushThemeBackgroundToNative } from '@/lib/platform/android-theme-bridge'
import { rememberWindowBackground } from '@/lib/platform/window'
import { type Look, PREFERENCES, readPreference, writePreference } from '@/lib/preferences'
import { PRINT_FILL } from '@/lib/print-fill'

export type ThemePreference =
  | 'light'
  | 'dark'
  | 'auto'
  | 'solarized-light'
  | 'solarized-dark'
  | 'dracula'
  | 'one-dark-pro'

const STORAGE_KEY = 'theme-preference'

/** All valid themes — used for localStorage validation. */
const ALL_THEMES: readonly ThemePreference[] = [
  'light',
  'dark',
  'auto',
  'solarized-light',
  'solarized-dark',
  'dracula',
  'one-dark-pro',
] as const

/** Theme cycle for `cycleThemePreference` (classic light/dark/auto only). */
const CYCLE: ThemePreference[] = ['auto', 'dark', 'light']

/** Resolved theme is the actual visual theme after resolving 'auto'. */
export type ResolvedTheme = Exclude<ThemePreference, 'auto'>

/** The classes each theme puts on `<html>`; a theme card (`ThemeCards`) wears them too. */
export const THEME_CLASSES: Record<ResolvedTheme, readonly string[]> = {
  light: [],
  dark: ['dark'],
  'solarized-light': ['theme-solarized-light'],
  'solarized-dark': ['dark', 'theme-solarized-dark'],
  dracula: ['dark', 'theme-dracula'],
  'one-dark-pro': ['dark', 'theme-one-dark-pro'],
}

function isValidTheme(v: string | null): v is ThemePreference {
  return v !== null && (ALL_THEMES as readonly string[]).includes(v)
}

function readStoredTheme(): ThemePreference {
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    if (isValidTheme(stored)) return stored
  } catch {
    // localStorage unavailable
  }
  return 'auto'
}

// ── #733 — module-level preference store ─────────────────────────────
// localStorage is the canonical store; the listener set fans a write out
// to EVERY mounted useTheme instance so the two surfaces (App shell,
// Settings → Appearance) can never desync. `memoryPreference` only takes
// over when localStorage itself is unusable (private-mode quota, etc.) —
// in that degraded mode the preference still propagates across instances
// for the session, it just doesn't survive a relaunch.
const preferenceListeners = new Set<() => void>()
let memoryPreference: ThemePreference = 'auto'
let localStorageBroken = false

function getPreferenceSnapshot(): ThemePreference {
  if (localStorageBroken) return memoryPreference
  return readStoredTheme()
}

function getPreferenceServerSnapshot(): ThemePreference {
  return 'auto'
}

function subscribePreference(callback: () => void): () => void {
  preferenceListeners.add(callback)
  return () => {
    preferenceListeners.delete(callback)
  }
}

/** Keep the theme that is left for `cycleThemePreference` to come back to; System is neither side's. */
function rememberTheme(theme: ThemePreference): void {
  if (theme === 'light' || theme === 'solarized-light') {
    writePreference(PREFERENCES.lastLightTheme, theme)
  } else if (theme !== 'auto') {
    writePreference(PREFERENCES.lastDarkTheme, theme)
  }
}

/** Write the preference to the shared store and notify every instance. */
function setPreference(next: ThemePreference): void {
  if (getPreferenceSnapshot() === next) return
  rememberTheme(getPreferenceSnapshot())
  memoryPreference = next
  try {
    localStorage.setItem(STORAGE_KEY, next)
  } catch {
    // localStorage unavailable — degrade to the in-memory store so the
    // theme still changes (and stays consistent across instances) for
    // the rest of the session.
    localStorageBroken = true
  }
  for (const listener of preferenceListeners) listener()
}

/**
 * True from *Print…* to the end of the print. The page is light from the wait on, not only
 * from `beforeprint`: a diagram is drawn in the theme's colours, and takes time to be drawn again.
 */
let printing = false

function subscribePrinting(callback: () => void): () => void {
  const set = (next: boolean) => () => {
    printing = next
    callback()
  }
  const [start, end] = [set(true), set(false)]
  window.addEventListener(PRINT_FILL, start)
  window.addEventListener('afterprint', end)
  return () => {
    window.removeEventListener(PRINT_FILL, start)
    window.removeEventListener('afterprint', end)
  }
}

/** Subscribe to OS-level prefers-color-scheme changes. */
function subscribeMediaQuery(callback: () => void) {
  const mql = window.matchMedia('(prefers-color-scheme: dark)')
  mql.addEventListener('change', callback)
  return () => mql.removeEventListener('change', callback)
}

function getSystemDark() {
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

function getSystemDarkServer() {
  return false
}

function resolveTheme(theme: ThemePreference, systemDark: boolean): ResolvedTheme {
  if (theme === 'auto') return systemDark ? 'dark' : 'light'
  return theme
}

function isResolvedDark(resolved: ResolvedTheme): boolean {
  return THEME_CLASSES[resolved].includes('dark')
}

function shownLook(resolved: ResolvedTheme, look: Look): Look {
  return resolved === 'light' || resolved === 'dark' ? look : 'plain'
}

/**
 * With no transition for the change (`motion.css`): text would fade in from the old
 * theme's colour over a ground that has the new one's.
 */
function applyTheme(resolved: ResolvedTheme, look: Look) {
  const root = document.documentElement
  const classes = THEME_CLASSES[resolved]
  const others = Object.values(THEME_CLASSES)
    .flat()
    .filter((name) => !classes.includes(name))
  const has = (name: string): boolean => root.classList.contains(name)
  // Every view that asks for the theme comes by here when it opens.
  if (root.dataset['look'] === look && classes.every(has) && !others.some(has)) return
  root.setAttribute('data-theme-changing', '')
  // The second frame is the first after one that has painted the new colours.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => root.removeAttribute('data-theme-changing')),
  )
  root.classList.remove(...others)
  root.classList.add(...classes)
  root.setAttribute('data-look', look)
}

/**
 * Put the stored theme and look on `<html>`, before the first render (`main.tsx`), as
 * `public/theme.js` did before the first frame, unless no look was stored.
 *
 * A device with no look yet gets one here, once, and keeps it: Plain if its person
 * picked a theme before looks came, or they would find their Light or Dark changed,
 * and Spore print otherwise. It is saved, or somebody new who later picks Dark would
 * read as one of the first and drop to Plain.
 */
export function applyStoredTheme(): void {
  const preference = getPreferenceSnapshot()
  if (readPreference(PREFERENCES.look) === 'default') {
    writePreference(PREFERENCES.look, preference === 'auto' ? 'spore' : 'plain')
  }
  const resolved = resolveTheme(preference, getSystemDark())
  applyTheme(resolved, shownLook(resolved, readLook()))
}

/**
 * Change to the last theme picked of the other side, light or dark. Where that is Light
 * or Dark, advance one step through `auto → dark → light`, skipping a
 * step that would not change the visible theme. Module-level so the palette
 * (outside the React tree) and every hook instance share one cycle.
 */
export function cycleThemePreference(): void {
  // Read both inputs LIVE from their stores — never from a render-time
  // closure — so the cycle always starts from the preference the user
  // most recently chose anywhere in the app.
  const prev = getPreferenceSnapshot()
  const sd = getSystemDark()
  const prevDark = isResolvedDark(resolveTheme(prev, sd))
  const other = prevDark
    ? readPreference(PREFERENCES.lastLightTheme)
    : readPreference(PREFERENCES.lastDarkTheme)
  if (other !== 'light' && other !== 'dark') {
    setPreference(other)
    return
  }
  // Start from prev's position in the classic CYCLE. If prev is outside
  // CYCLE (one of the custom themes), `indexOf` returns -1 which causes
  // `(-1 + 1) % 3 === 0 → 'auto'` — a sensible fallback that re-enters the
  // classic cycle from the beginning.
  const idx = CYCLE.indexOf(prev)
  // Smart skip: advance through the cycle until we find a state
  // that resolves to a different isDark value, avoiding visual no-ops.
  for (let step = 1; step <= CYCLE.length; step++) {
    const candidate = CYCLE[(idx + step) % CYCLE.length] as ThemePreference
    const candidateDark = isResolvedDark(resolveTheme(candidate, sd))
    if (candidateDark !== prevDark) {
      setPreference(candidate)
      return
    }
  }
  // Fallback: advance one step (reached only if every cycle candidate
  // matches prev's isDark, e.g. with 3 states it shouldn't happen).
  setPreference(CYCLE[(idx + 1) % CYCLE.length] as ThemePreference)
}

export interface UseThemeReturn {
  theme: ThemePreference
  isDark: boolean
  /** The look on screen. */
  look: Look
  setTheme: (theme: ThemePreference) => void
}

export function useTheme(): UseThemeReturn {
  // Every instance reads the SAME module-level preference store,
  // so a Settings change reaches the App shell instance synchronously.
  const theme = useSyncExternalStore(
    subscribePreference,
    getPreferenceSnapshot,
    getPreferenceServerSnapshot,
  )

  // Track OS dark mode for 'auto' — listen for changes via useSyncExternalStore
  const systemDark = useSyncExternalStore(subscribeMediaQuery, getSystemDark, getSystemDarkServer)

  // Paper is white: print Light, in Plain.
  const isPrinting = useSyncExternalStore(
    subscribePrinting,
    () => printing,
    () => false,
  )

  const resolved = isPrinting ? 'light' : resolveTheme(theme, systemDark)
  const isDark = isResolvedDark(resolved)
  const chosenLook = useLook().look
  const look = isPrinting ? 'plain' : shownLook(resolved, chosenLook)

  useEffect(() => {
    applyTheme(resolved, look)
    // Re-painted on every change of theme or look, not only once at
    // Android activity creation; see module doc above and
    // `android-theme-bridge.ts`. No-op off Android.
    pushThemeBackgroundToNative(isResolvedDark(resolved))
    rememberWindowBackground()
    // For a print the webview starts itself. `beforeprint` runs before it lays
    // the page out.
    const printLight = () => applyTheme('light', 'plain')
    const restore = () => applyTheme(resolved, look)
    window.addEventListener('beforeprint', printLight)
    window.addEventListener('afterprint', restore)
    return () => {
      window.removeEventListener('beforeprint', printLight)
      window.removeEventListener('afterprint', restore)
    }
  }, [resolved, look])

  const setTheme = useCallback((next: ThemePreference) => {
    setPreference(next)
  }, [])

  return { theme, isDark, look, setTheme }
}

/**
 * Test-only — restore the module-level store's degraded-mode flags so a
 * test that breaks `localStorage` can't leak the in-memory fallback into
 * subsequent tests. The happy path needs no reset: localStorage is the
 * canonical store and tests already clear it between cases.
 */
export function __resetThemeStoreForTests(): void {
  memoryPreference = 'auto'
  localStorageBroken = false
}
