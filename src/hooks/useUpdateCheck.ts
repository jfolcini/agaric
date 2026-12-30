/**
 * useUpdateCheck — desktop auto-update wire-up (FE half).
 *
 * Fires at most once per 24 h on app boot to ask the Tauri updater plugin
 * whether a new release is available. When an update is found, a sonner
 * toast is raised with two actions:
 *
 *   - **Install & restart** — flushes pending drafts (mid-edit safety),
 *     downloads + installs the update, then relaunches the app via
 *     `@tauri-apps/plugin-process#relaunch`.
 *   - **Later** — dismisses the toast (sonner handles this via the
 *     `cancel` field).
 *
 * Android has no Tauri updater plugin: it updates by installing a newer APK
 * from the releases page. There the same once-a-day check asks the backend
 * whether the newest release is newer than this build
 * (`commands.checkLatestRelease`) and, when it is, raises the toast
 * with one action that opens the releases page. Nothing is downloaded. Any
 * other mobile platform checks nothing.
 *
 * A copy a package manager or store installed (Snap, the Microsoft Store,
 * Google Play) is updated by that tool, and the backend registers no updater
 * plugin there. The boot effect asks the backend's `self_update_disabled`
 * command before firing, on Android too, and does nothing when it reports
 * `true`; Settings → Help reads the same answer through `useSelfUpdateDisabled`.
 *
 * The 24-hour debounce uses `localStorage` (`agaric:last-update-check`)
 * so it survives page reloads. The exported `checkForUpdatesNow()`
 * function bypasses the debounce and always surfaces a confirmation
 * toast — it is what the Settings → Help `t('help.updateCheckNowButton')` button calls.
 *
 * Boot-check errors don't raise a toast — a connection blip at startup
 * shouldn't pester the user — but they are NO LONGER swallowed: every
 * outcome (checking / up-to-date / available / error) is recorded in a
 * persisted status the Settings → Help card reads via `useUpdateStatus`,
 * so a silent boot failure leaves a visible line. The manual path
 * additionally surfaces failures as a toast.
 */

// Hoist `@tauri-apps/plugin-process` (used in performInstall) to the top
// so the dynamic chunk is fetched at module load, not at click time.
// If the network drops between `install()` (which succeeded)
// and a lazy import of `relaunch`, the install completes but the
// relaunch silently fails — pre-fetching the relaunch chunk closes that
// gap. The plugin-updater import stays lazy because (a) it's only used
// in two flows that may never fire (mobile / debounced) and (b) it's
// the larger of the two chunks.
import { useQuery } from '@tanstack/react-query'
import { relaunch } from '@tauri-apps/plugin-process'
import { useEffect, useSyncExternalStore } from 'react'

import { isPluginUnavailable, unwrap } from '@/lib/app-error'
import { commands } from '@/lib/bindings'
import { RELEASES_URL } from '@/lib/config'
import { formatErrorForDisplay } from '@/lib/error-display'
import { i18n } from '@/lib/i18n'
import { logger } from '@/lib/logger'
import { notify } from '@/lib/notify'
import { openUrl } from '@/lib/open-url'
import { isAndroid, isMobilePlatform } from '@/lib/platform'
import type { UpdateStatusValue } from '@/lib/preferences'
import {
  DEFAULT_UPDATE_STATUS,
  PREFERENCES,
  readPreference,
  removePreference,
  writePreference,
} from '@/lib/preferences'
import { queryClient } from '@/lib/query-client'
import { saveBeforeExit } from '@/lib/unanswered-writes'

/** localStorage key holding the ISO timestamp of the last successful update check. */
export const LAST_UPDATE_CHECK_STORAGE_KEY = PREFERENCES.lastUpdateCheck.key

/** 24 hours in milliseconds — the boot-check debounce window. */
const ONE_DAY_MS = 24 * 60 * 60 * 1000

/** Stable sonner toast id for the update-available toast; dedupes across renders. */
const UPDATE_AVAILABLE_TOAST_ID = 'update-available'

/** Read the last-check ISO timestamp from localStorage, defensively. */
function readLastCheckIso(): string | null {
  return typeof localStorage === 'undefined' ? null : readPreference(PREFERENCES.lastUpdateCheck)
}

/** Persist the last-check ISO timestamp, defensively. */
function writeLastCheckIso(iso: string): void {
  if (typeof localStorage === 'undefined') return
  writePreference(PREFERENCES.lastUpdateCheck, iso)
}

// ── Update-status store ─────────────────────────────────────────────
//
// A tiny module-level external store holding the LAST update-check outcome so
// the Settings → Help card always shows state (up-to-date / available / error /
// checking) instead of only a bare button. Both the boot path and the manual
// button funnel their result through `setUpdateStatus`, which mirrors the
// outcome to `localStorage` (via the shared `preferences` util — no parallel
// store) and notifies subscribers. `useUpdateStatus` exposes it reactively so a
// boot check that completes while Settings is open updates the card live.
//
// Terminal states (up-to-date/available/error) are persisted; the transient
// `'checking'` state is in-memory only, so a reload while the debounce window
// is closed never leaves the card stuck on "Checking…".

let currentStatus: UpdateStatusValue =
  typeof localStorage === 'undefined'
    ? DEFAULT_UPDATE_STATUS
    : readPreference(PREFERENCES.updateStatus)

const statusListeners = new Set<() => void>()

function notifyStatusListeners(): void {
  for (const listener of statusListeners) listener()
}

/**
 * Publish a new update-check status. `persist` defaults to true (terminal
 * states are written to localStorage); pass `false` for the transient
 * `'checking'` state so it never survives a reload.
 */
function setUpdateStatus(next: UpdateStatusValue, persist = true): void {
  currentStatus = next
  if (persist && typeof localStorage !== 'undefined') {
    writePreference(PREFERENCES.updateStatus, next)
  }
  notifyStatusListeners()
}

// Keep the in-memory snapshot in sync when ANOTHER window writes the status
// (multi-window desktop): `writePreference` broadcasts a synthetic StorageEvent
// same-tab and the browser fires the native event cross-tab. Guarded by the key
// so unrelated preference writes don't churn the store.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== PREFERENCES.updateStatus.key) return
    currentStatus = readPreference(PREFERENCES.updateStatus)
    notifyStatusListeners()
  })
}

function subscribeUpdateStatus(listener: () => void): () => void {
  statusListeners.add(listener)
  return () => {
    statusListeners.delete(listener)
  }
}

function getUpdateStatusSnapshot(): UpdateStatusValue {
  return currentStatus
}

/**
 * Read the last update-check outcome reactively. Returns a referentially
 * stable snapshot between transitions (the `useSyncExternalStore` contract) —
 * `currentStatus` is only replaced by `setUpdateStatus` / the storage listener.
 */
export function useUpdateStatus(): UpdateStatusValue {
  return useSyncExternalStore(
    subscribeUpdateStatus,
    getUpdateStatusSnapshot,
    getUpdateStatusSnapshot,
  )
}

/**
 * Resolve the currently-running app version via `@tauri-apps/api/app`. Lazy
 * import (mirrors the updater/plugin-process chunking) + defensive: a
 * browser/dev session without the Tauri runtime returns `undefined` rather
 * than throwing into the check flow.
 */
export async function resolveCurrentVersion(): Promise<string | undefined> {
  try {
    const { getVersion } = await import('@tauri-apps/api/app')
    return await getVersion()
  } catch (err) {
    logger.warn('updater', 'getVersion() failed; current version unknown', undefined, err)
    return undefined
  }
}

/**
 * True iff a package manager or store installed this copy, per the backend's
 * `self_update_disabled` command (`src-tauri/src/commands/mod.rs`), the same
 * predicate that keeps `tauri_plugin_updater` unregistered there.
 *
 * Defaults to `false` on any IPC failure: a transient error must not turn
 * updates off for an install that has no other source of them.
 */
async function isSelfUpdateDisabled(): Promise<boolean> {
  try {
    const result = await commands.selfUpdateDisabled()
    return result.status === 'ok' && result.data
  } catch (err) {
    logger.warn(
      'updater',
      'self_update_disabled check failed; assuming self-update',
      undefined,
      err,
    )
    return false
  }
}

/**
 * Whether a package manager or store owns updates for this copy (see
 * `isSelfUpdateDisabled`); `undefined` until the backend answers.
 */
export function useSelfUpdateDisabled(): boolean | undefined {
  const { data } = useQuery(
    { queryKey: ['selfUpdateDisabled'], queryFn: isSelfUpdateDisabled },
    queryClient,
  )
  return data
}

/** True iff the last successful check was less than 24 h ago. */
function isWithinDebounceWindow(nowMs: number): boolean {
  const iso = readLastCheckIso()
  if (iso == null) return false
  const last = Date.parse(iso)
  if (Number.isNaN(last)) return false
  const delta = nowMs - last
  // Guard against future timestamps (clock skew, NTP roll-back, another
  // window writing a future ISO by accident). A negative delta means
  // the stored timestamp is ahead of "now" — treat as stale and re-check
  // rather than suppress forever.
  if (delta < 0) return false
  return delta < ONE_DAY_MS
}

/** What the install needs of `@tauri-apps/plugin-updater`'s `Update`. */
interface InstallableUpdate {
  version: string
  download: () => Promise<void>
  install: () => Promise<void>
}

/** Trigger the install-and-relaunch flow. Flushes drafts first. */
async function performInstall(update: InstallableUpdate): Promise<void> {
  try {
    // Mid-edit safety — flush any pending drafts before tearing the
    // process down. Failures here ABORT the install: losing a draft
    // to an interrupted install is the worst case, so we'd rather the
    // user retry than ship a partial save. The rejection bubbles to
    // the outer catch and routes through the same toast-cleanup path
    // as a download failure. The press that got here took focus from the
    // editor, which saved: a row an editor still dirty behind this flush saved
    // again would be replayed on the text the flush wrote, its change twice.
    unwrap(await commands.flushAllDrafts())
    await update.download()
    // On Windows the install ends the app itself.
    await saveBeforeExit()
    await update.install()
    await saveBeforeExit()
    await relaunch()
  } catch (err) {
    logger.error('updater', 'Update install failed', undefined, err)
    // Dismiss the persistent "update available" toast so the user
    // doesn't have a stale Install button still clickable, AND clear
    // the LS timestamp so the next boot re-tries the check sooner
    // (avoids a 24 h silent wait after a failed install attempt).
    notify.dismiss(UPDATE_AVAILABLE_TOAST_ID)
    if (typeof localStorage !== 'undefined') {
      removePreference(PREFERENCES.lastUpdateCheck)
    }
    notify.error(
      // The updater plugin rejects with its reason as a bare string.
      err instanceof Error || typeof err === 'string'
        ? i18n.t('help.updateInstallFailedReason', { reason: formatErrorForDisplay<unknown>(err) })
        : i18n.t('help.updateInstallFailedToast'),
    )
  }
}

/**
 * Show the "update available" toast with Install & restart + Later
 * actions. Uses a stable id so re-renders / repeat checks don't stack
 * multiple toasts.
 */
function showUpdateAvailableToast(update: InstallableUpdate): void {
  notify.message(i18n.t('help.updateAvailableToast', { version: update.version }), {
    id: UPDATE_AVAILABLE_TOAST_ID,
    duration: Number.POSITIVE_INFINITY,
    action: {
      label: i18n.t('help.updateInstallActionLabel'),
      onClick: () => {
        void performInstall(update)
      },
    },
    cancel: {
      label: i18n.t('help.updateLaterActionLabel'),
      onClick: () => {
        // Sonner auto-dismisses on cancel click; nothing else to do.
      },
    },
  })
}

/** Shape of the object returned by `@tauri-apps/plugin-updater#check`. */
type UpdaterCheckResult =
  | (InstallableUpdate & {
      /** Currently-running version per the updater metadata (may be absent in older plugin versions). */
      currentVersion?: string
    })
  | null

// In-flight check guard. Both the boot effect and the manual button
// route through `runUpdateCheck`; without this, a fast user click while
// the boot check is still pending issues two parallel `check()` round
// trips (doubled network cost + a race in `writeLastCheckIso`). The
// guard returns the existing promise so the second caller sees the
// same outcome as the first.
let inFlightCheck: Promise<void> | null = null

/**
 * Run the updater check + handle the result. Shared between the boot
 * effect and the manual `t('help.updateCheckNowButton')` flow; `silentOnNoUpdate` controls
 * whether a confirmation toast fires when there's nothing new.
 *
 * Not `async` — the body either short-circuits (returns `undefined`
 * for mobile) or returns an existing/newly-created promise directly.
 * Marking it `async` would add an unnecessary microtask hop AND trip
 * oxlint's `typescript/require-await` rule.
 */
function runUpdateCheck(silentOnNoUpdate: boolean): Promise<void> | undefined {
  if (isMobilePlatform()) return undefined
  if (inFlightCheck != null) return inFlightCheck
  inFlightCheck = runUpdateCheckInner(silentOnNoUpdate).finally(() => {
    inFlightCheck = null
  })
  return inFlightCheck
}

async function runUpdateCheckInner(silentOnNoUpdate: boolean): Promise<void> {
  // Reflect the in-flight check on the Help card, preserving any prior
  // version context. Transient — not persisted (see `setUpdateStatus`).
  setUpdateStatus({ ...currentStatus, status: 'checking' }, false)

  let update: UpdaterCheckResult
  try {
    const { check } = await import('@tauri-apps/plugin-updater')
    update = (await check()) as UpdaterCheckResult
  } catch (err) {
    // Capture the failure on the status card instead of swallowing it — a
    // silent boot-time failure is exactly what left users with no signal.
    // `lastCheckedAt` stays the time of the last check that got an answer.
    setUpdateStatus({ ...currentStatus, status: 'error' })
    if (silentOnNoUpdate) {
      // A desktop build that reaches this check registers the updater; only the browser has none.
      if (isPluginUnavailable(err)) logger.debug('updater', 'no updater plugin; boot check skipped')
      else logger.warn('updater', 'Update check failed (silent boot path)', undefined, err)
    } else {
      logger.error('updater', 'Update check failed (manual path)', undefined, err)
      notify.error(i18n.t('help.updateCheckFailedLabel'))
    }
    return
  }
  // Persist the timestamp on every successful round-trip, regardless of
  // whether an update was found — the debounce protects against repeat
  // network hits, not against repeat "no update" confirmations.
  const nowIso = new Date().toISOString()
  writeLastCheckIso(nowIso)
  if (update != null) {
    // `currentVersion` comes free from the updater metadata when an update
    // exists — no extra `getVersion()` round-trip needed.
    setUpdateStatus({
      status: 'available',
      currentVersion: update.currentVersion,
      availableVersion: update.version,
      lastCheckedAt: nowIso,
    })
    showUpdateAvailableToast(update)
  } else {
    // No update: resolve the running version separately so the card can show
    // "Up to date (v{current})".
    const currentVersion = await resolveCurrentVersion()
    setUpdateStatus({ status: 'up-to-date', currentVersion, lastCheckedAt: nowIso })
    if (!silentOnNoUpdate) {
      notify.success(i18n.t('help.updateNoneFoundToast'))
    }
  }
}

// ── Android ──────────────────────────────────────────────────────────

let inFlightAndroidCheck: Promise<void> | null = null

/**
 * Ask the backend whether a newer release exists and say so, with a button to
 * the releases page. A check that fails logs a warning and shows nothing: the
 * phone is often offline, and the next launch or resume asks again.
 */
async function runAndroidReleaseCheck(runningVersion: string | undefined): Promise<void> {
  let newer: string | null
  try {
    newer = unwrap(await commands.checkLatestRelease())
  } catch (err) {
    logger.warn('updater', 'Android release check failed', undefined, err)
    return
  }
  const nowIso = new Date().toISOString()
  writeLastCheckIso(nowIso)
  if (newer == null) {
    setUpdateStatus({ status: 'up-to-date', currentVersion: runningVersion, lastCheckedAt: nowIso })
    return
  }
  setUpdateStatus({
    status: 'available',
    currentVersion: runningVersion,
    availableVersion: newer,
    lastCheckedAt: nowIso,
  })
  notify.message(i18n.t('help.updateAvailableToast', { version: newer }), {
    id: UPDATE_AVAILABLE_TOAST_ID,
    duration: Number.POSITIVE_INFINITY,
    action: {
      label: i18n.t('help.updateOpenReleasesButton'),
      onClick: () => {
        void openUrl(RELEASES_URL)
      },
    },
  })
}

/**
 * Android's once-a-day attempt, behind the debounce the desktop check uses.
 * A stored "update available" that was recorded by another build is about a
 * version the user has since installed, so it is checked again at once.
 */
async function attemptAndroidReleaseCheck(): Promise<void> {
  const runningVersion = await resolveCurrentVersion()
  const recordedByAnotherBuild =
    currentStatus.status === 'available' && currentStatus.currentVersion !== runningVersion
  if (!recordedByAnotherBuild && isWithinDebounceWindow(Date.now())) return
  inFlightAndroidCheck ??= runAndroidReleaseCheck(runningVersion).finally(() => {
    inFlightAndroidCheck = null
  })
  await inFlightAndroidCheck
}

/**
 * Manual `t('help.updateCheckNowButton')` entry point — bypasses the 24 h debounce and
 * always shows a toast (either update-available or the no-update
 * confirmation). Used by the Settings → Help button.
 */
export async function checkForUpdatesNow(): Promise<void> {
  await runUpdateCheck(false)
}

/**
 * Empty-deps boot effect. Skips entirely (registers nothing) when the backend
 * reports that a package manager or store owns updates for this copy (see
 * `isSelfUpdateDisabled`) or on a mobile platform other than Android. On
 * Android it runs `attemptAndroidReleaseCheck` at boot and each time the app
 * comes back to the front, unless Google Play installed it.
 *
 * Otherwise, in addition to firing an initial `runUpdateCheck` in
 * silent mode, this registers a 24 h `setInterval` re-check plus
 * `visibilitychange` (tab/window regains focus) and `online` (network
 * restored) listeners that re-check immediately — so a long-running or
 * autostarted instance (tray, `tauri-plugin-autostart`) doesn't stay
 * stuck at a single boot-time check for days/weeks.
 *
 * Every one of these re-check triggers routes through the same
 * `isWithinDebounceWindow` guard the boot check uses (localStorage
 * records a successful check less than 24 h ago), plus the
 * `runUpdateCheck` in-flight guard — that's what makes it safe to call
 * `attemptCheck` on every focus/reconnect without a second debounce
 * here.
 */
export function useUpdateCheck(): void {
  useEffect(() => {
    if (isAndroid()) {
      const attemptOnResume = (): void => {
        if (document.visibilityState === 'visible') void attemptAndroidReleaseCheck()
      }
      let cancelled = false
      void (async () => {
        if (await isSelfUpdateDisabled()) return
        if (cancelled) return
        void attemptAndroidReleaseCheck()
        document.addEventListener('visibilitychange', attemptOnResume)
      })()
      return () => {
        cancelled = true
        document.removeEventListener('visibilitychange', attemptOnResume)
      }
    }
    if (isMobilePlatform()) return

    const attemptCheck = (): void => {
      if (isWithinDebounceWindow(Date.now())) return
      void runUpdateCheck(true)
    }

    let intervalId: ReturnType<typeof setInterval> | undefined
    const handleVisibilityChange = (): void => {
      if (document.visibilityState === 'visible') {
        attemptCheck()
      }
    }
    const handleOnline = (): void => {
      attemptCheck()
    }

    // The self-update check is an IPC round-trip, so wiring up (initial check +
    // interval + listeners) happens once the backend answers; `cancelled`
    // guards against an unmount during that await.
    let cancelled = false
    void (async () => {
      if (await isSelfUpdateDisabled()) return
      if (cancelled) return
      attemptCheck()
      intervalId = setInterval(attemptCheck, ONE_DAY_MS)
      document.addEventListener('visibilitychange', handleVisibilityChange)
      window.addEventListener('online', handleOnline)
    })()

    return () => {
      cancelled = true
      if (intervalId !== undefined) clearInterval(intervalId)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      window.removeEventListener('online', handleOnline)
    }
  }, [])
}
