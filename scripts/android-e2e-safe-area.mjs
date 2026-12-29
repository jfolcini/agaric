#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────
// Android on-device e2e: the app must not occupy the system bars, and
// the header hamburger must actually be tappable (#4301), with the bottom bar
// clear of the navigation bar (#7609).
//
// WHY THIS IS A DEVICE TEST AND NOT A VITEST/PLAYWRIGHT ONE
// ---------------------------------------------------------
// The bug this pins lives entirely BELOW the web layer. `targetSdk = 36`
// forces the activity edge-to-edge, so the webview is laid out at the full
// display size; the status bar window then sits above the app window in the
// z-order and swallows every touch in its strip. A jsdom test sees correct
// markup, and a Playwright/Chromium test sees a viewport that starts at the
// top of the window — because in a browser it does. Neither can observe an
// Android window inset, which is the only thing that was wrong.
//
// It also cannot be replaced by "screenshot the app and look at it": the
// system clock is drawn in the OS's own tint, and against a light app header
// in night mode it is white-on-white — visually absent while the status bar
// is in fact present and eating the taps. The regression is invisible to the
// eye and obvious to the accessibility tree, so that is what we assert on.
//
// WHAT IT ASSERTS
// ---------------
//   1. The webview's on-screen bounds sit inside the system-bar safe rect.
//   2. The hamburger's bounds sit inside that rect too — bounds that merely
//      LOOK right on screen are not enough, they must be out of the strip
//      the status bar window claims. So do the bottom bar's, at the other end:
//      its capture button is as tall as the bar.
//   3. Tapping the hamburger at its real screen coordinates opens the nav
//      drawer. This is the user-visible claim, and it is the assertion that
//      cannot be satisfied by geometry that happens to be correct while the
//      touch target is not.
//
// Assertions 1 and 2 come from `adb shell dumpsys window`'s `InsetsState`,
// which is the window manager's own record — NOT anything the app reports
// about itself. A test that asked the app where it thought it was would pass
// on exactly the builds that are broken.
//
// WHAT RUNS THIS
// -------------
// `.github/workflows/android-launch-smoke.yml` runs it on an emulator after
// the launch smoke, nightly and before every release (#6553), so a
// regression of #4301 goes red there, a day or a release late. Run it by hand
// (`npm run test:e2e-android`) against a device after touching
// MainActivity.kt, the mobile header, or anything else that moves the app's
// top edge, and on a phone whose insets the emulator does not have.
//
// Usage:
//   node scripts/android-e2e-safe-area.mjs [--apk <path>] [--serial <id>] [--pkg <id>]
//
// Requires a single connected, UNLOCKED device or emulator (or $ANDROID_SERIAL).
// Exits non-zero with a diagnosis on failure.
// ─────────────────────────────────────────────────────────────────────

import { execFileSync } from 'node:child_process'
import { existsSync, writeSync } from 'node:fs'

import { KEYCODE_ESCAPE } from './android-device.mjs'
import { english } from './android-ui-labels.mjs'

/**
 * The application id to drive. Overridable with `--pkg` because a locally
 * built debug APK cannot be installed over a release-signed one without
 * uninstalling it first — and on a real device that wipes the user's notes.
 * Building the debug APK under a suffixed application id lets it sit beside
 * the real install instead. The Java package (and so the activity class) is
 * the namespace, which the suffix does not touch.
 */
let PKG = 'com.agaric.app'
const ACTIVITY_CLASS = 'com.agaric.app.MainActivity'

// ── the UI strings this drives on ────────────────────────────────────
//
// Read from the English catalog, so a reworded value there cannot leave a stale
// copy here. A device whose locale is not English still turns every lookup into
// "not found"; the failure paths say so (see `waitForApp`).

/** `t('sidebar.openMenu')`: the hamburger's aria-label. */
const MENU_LABEL = english('sidebar.openMenu')
/** The bottom bar's middle button. */
const CAPTURE_LABEL = english('quickCapture.openButton')
/**
 * `t('sidebar.settings')` / `t('bookmarks.title')`. The drawer-open marker has
 * to be something that is absent while the drawer is closed; the drawer-only
 * entries qualify and the sr-only sheet title does not always surface as its
 * own node.
 */
const DRAWER_MARKERS = [english('sidebar.settings'), english('bookmarks.title')]
/**
 * `t('welcome.getStarted')` and `t('gestures.coachmark.dismiss')`. A fresh
 * install opens on the modal welcome dialog, and the first line written brings the
 * gestures; each makes everything behind it inert, including the hamburger,
 * which then does not appear in the accessibility tree at all. Left unhandled
 * the test reports "the app never rendered a menu control", which is true and
 * useless: the app is fine and the test is standing in front of a dialog.
 * Dismissing them is part of driving the app, not a workaround.
 */
const FIRST_RUN_DISMISS = [english('welcome.getStarted'), english('gestures.coachmark.dismiss')]

const READY_TIMEOUT_MS = 40_000
const POLL_MS = 750

/** `uiautomator dump` can only write to the device's filesystem, not to ours. */
const DUMP_PATH = '/sdcard/agaric-e2e.xml'

// ── adb plumbing ─────────────────────────────────────────────────────

let SERIAL = null

function adb(args, { allowFail = false } = {}) {
  const full = SERIAL ? ['-s', SERIAL, ...args] : args
  try {
    return execFileSync('adb', full, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  } catch (err) {
    // A missing `adb` on PATH is the failure a first-time runner is most
    // likely to hit, and left unhandled it throws a raw ENOENT stack instead
    // of one of this script's own diagnostics. Every call in this file goes
    // through this wrapper (including the one `resolveSerial` makes before
    // `SERIAL` is even set — `adb()` degrades to plain `adb <args>` while
    // `SERIAL` is null), so catching it once here covers every call site.
    const failure = /** @type {NodeJS.ErrnoException & { stderr?: string }} */ (err)
    if (failure.code === 'ENOENT') {
      fail(
        "'adb' is not on PATH",
        '  install the Android SDK platform-tools and add them to PATH, then re-run\n' +
          '  (Android Studio installs them under <sdk>/platform-tools).',
      )
    }
    if (allowFail) return ''
    throw new Error(`adb ${full.join(' ')} failed: ${failure.stderr || failure.message}`, {
      cause: err,
    })
  }
}

/**
 * Delete the scratch dump from the device.
 *
 * Called on EVERY exit path, not just the happy one: a failing run used to
 * leave `/sdcard/agaric-e2e.xml` behind on someone's phone, and a stale file is
 * worse than litter — `dumpNodes` tolerates a failed `uiautomator dump` and
 * then `cat`s whatever is there, so a leftover from an earlier run reads as the
 * current screen. Best-effort by construction: cleanup must never mask the
 * diagnosis on its way out.
 */
function removeDump() {
  if (!SERIAL) return
  try {
    adb(['shell', 'rm', '-f', DUMP_PATH], { allowFail: true })
  } catch {
    // Ignored on purpose — see above.
  }
}

// Re-entrancy guard: `fail()` calls `removeDump()`, which calls `adb()`,
// which itself calls `fail()` on an ENOENT (see `adb()`'s catch). If `adb`
// vanishes from PATH mid-run — after `SERIAL` is already set, so
// `removeDump` does not short-circuit — that is a `fail → removeDump → adb →
// fail → …` cycle with no base case. `process.exit()` terminates immediately
// regardless of call-stack depth, so detecting the re-entry and exiting right
// there (skipping the second cleanup attempt, which is what would loop) is
// enough to stop it without ever unwinding the recursion.
let failing = false

/** @returns {never} */
function fail(message, detail) {
  if (failing) process.exit(1)
  failing = true
  // `process.exit` below skips any pending `finally`, so clean up here rather
  // than relying on the caller's.
  removeDump()
  // NOT `console.error`: when stderr is a pipe (`… 2>&1 | tee log.txt`,
  // exactly how this script is meant to be run unattended) Node's stream
  // write is ASYNCHRONOUS, and `process.exit()` tears the process down
  // before a pending write flushes — the message is silently dropped. That
  // message is the entire point of this function, so it cannot go through
  // the async path. `writeSync` on fd 2 blocks until the bytes are actually
  // written, which guarantees they land before `process.exit` runs.
  writeSync(2, `\n✗ ${message}\n`)
  if (detail) writeSync(2, `${detail}\n`)
  process.exit(1)
}

function resolveSerial(requested) {
  // Routed through `adb()`, not a bare `execFileSync`, so a missing `adb`
  // surfaces the same diagnostic as every other call in this script (see the
  // ENOENT handling in `adb()`) instead of an uncaught stack. `SERIAL` is
  // still null here, so `adb()` runs plain `adb devices` with no `-s` prefix
  // — identical to the call this replaces.
  const listed = adb(['devices'])
    .split('\n')
    .slice(1)
    .map((l) => l.trim())
    .filter((l) => l.endsWith('\tdevice'))
    .map((l) => l.split('\t')[0])

  if (requested) {
    if (!listed.includes(requested)) {
      fail(`device '${requested}' is not connected`, `connected: ${listed.join(', ') || '(none)'}`)
    }
    return requested
  }
  if (listed.length === 0)
    fail('no connected Android device or emulator', 'start one, then re-run.')
  if (listed.length > 1) {
    fail('more than one device connected', `pass --serial <id>; saw: ${listed.join(', ')}`)
  }
  return listed[0]
}

// ── system truth: where the system bars actually are ─────────────────

/**
 * Read the window manager's own inset bookkeeping.
 *
 * Mirrors what `WindowInsetsCompat.getInsets(systemBars() | displayCutout())`
 * computes natively: each visible source contributes to the edge named by its
 * `sideHint`, and the largest contribution per edge wins.
 *
 * This used to also parse `mDisplayFrame` out of the same dump and compute
 * each edge as `display.{width,height} - inset.{right,bottom}`, where
 * `inset.{right,bottom}` was itself `display.{width,height} - rect.{left,top}`.
 * The display term cancels out of that round trip algebraically —
 * `safe.bottom = height - (height - rect.top) = rect.top` for whatever value
 * `height` held — so the safe rect's correctness never actually depended on
 * `mDisplayFrame` being read correctly. What it bought instead was a new
 * failure mode: the regex matched the FIRST `mDisplayFrame` anywhere after
 * the `WindowInsetsStateController` marker with no bound on how far past it,
 * so it could pick up a later, unrelated window's frame, and a dump that
 * omitted the line failed the whole run for a value the result never used.
 * Removed rather than hardened — the near edge of a TOP/LEFT source and the
 * near edge of a BOTTOM/RIGHT source are exactly the safe rect's edges on
 * their own, with no display size needed to state them.
 *
 * The one thing this loses: on an edge with NO source at all (there is
 * usually no left/right system bar on a phone), the true safe edge is the
 * physical display edge, and there is now nothing in this function that
 * knows what that is. `safe.right`/`safe.bottom` are left as `Infinity` in
 * that case — an honest "unconstrained on this edge", not a guess — and
 * `assertFillsSafeRect` below skips checking an edge it has no finite value
 * for rather than fabricate one.
 */
function readSafeRect() {
  const dump = adb(['shell', 'dumpsys', 'window'])
  const start = dump.indexOf('WindowInsetsStateController')
  if (start < 0) fail('could not find WindowInsetsStateController in `dumpsys window`')
  const section = dump.slice(start)

  const wanted = new Set(['statusBars', 'navigationBars', 'displayCutout'])
  const safe = { left: 0, top: 0, right: Infinity, bottom: Infinity }

  // `InsetsSource` lines as they appear in the dump, whatever their shape. Used
  // only to tell a PARSER problem from a DEVICE STATE one below.
  const rawSourceLines = section
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('InsetsSource'))

  const re =
    /InsetsSource id=\S+ type=(\w+) frame=\[(\d+),(\d+)\]\[(\d+),(\d+)\] visible=(true|false)(?:[^\n]*?sideHint=(\w+))?/g
  let m
  let parsed = 0
  let sources = 0
  while ((m = re.exec(section)) !== null) {
    parsed += 1
    const [, type, l, t, r, b, visible, sideHint] = m
    if (!wanted.has(type) || visible !== 'true') continue
    const rect = { left: +l, top: +t, right: +r, bottom: +b }
    // Android before 14 prints no `sideHint`: a bar hugs the edge it starts at.
    const horizontal = rect.right - rect.left > rect.bottom - rect.top
    const side =
      sideHint ??
      (horizontal ? (rect.top === 0 ? 'TOP' : 'BOTTOM') : rect.left === 0 ? 'LEFT' : 'RIGHT')
    // A zero-area source claims nothing.
    if (rect.right <= rect.left || rect.bottom <= rect.top) continue
    sources += 1
    if (side === 'TOP') safe.top = Math.max(safe.top, rect.bottom)
    else if (side === 'BOTTOM') safe.bottom = Math.min(safe.bottom, rect.top)
    else if (side === 'LEFT') safe.left = Math.max(safe.left, rect.right)
    else if (side === 'RIGHT') safe.right = Math.min(safe.right, rect.left)
  }
  // Two very different failures used to share one message. `dumpsys window` is
  // a debugging dump, not an API: its wording drifts between Android versions.
  // If the regex above stops matching, "no visible inset sources" is a lie that
  // sends the reader to fiddle with the device's display settings, when what
  // actually needs changing is this file. Separate them.
  if (parsed === 0) {
    fail(
      'could not parse ANY `InsetsSource` line out of `dumpsys window`',
      [
        '  This is a PARSER mismatch, not a device state: `dumpsys window` is an',
        '  unstable debugging format and its wording changes between Android',
        '  versions. Update the regex in readSafeRect() to match this device.',
        '',
        rawSourceLines.length > 0
          ? `  a line it could not parse:\n    ${rawSourceLines[0]}`
          : '  the dump contains no `InsetsSource` lines at all — the whole section may have been renamed.',
      ].join('\n'),
    )
  }
  if (sources === 0) {
    fail(
      'no visible system-bar inset sources found',
      [
        `  ${parsed} \`InsetsSource\` line(s) parsed cleanly, but none was both visible`,
        `  and of a type this test wants (${[...wanted].join(', ')}).`,
        '',
        '  Most likely the device is in an immersive/fullscreen state — this test',
        '  needs the normal bars shown. If the bars ARE visible, check whether the',
        '  platform renamed those types.',
      ].join('\n'),
    )
  }

  return { safe }
}

// ── app truth: where the app's views actually are ────────────────────

/**
 * The device's UI locale (e.g. `en-US`, `es_ES`), or null if unreadable.
 *
 * Only consulted when a lookup has already failed: every string this script
 * matches on is an English literal, so a device set to anything else fails
 * every one of them, and that is worth naming before the reader goes hunting
 * through `adb logcat` for an app that is working perfectly.
 */
function deviceLocale() {
  for (const prop of ['persist.sys.locale', 'ro.product.locale']) {
    const value = adb(['shell', 'getprop', prop], { allowFail: true }).trim()
    if (value) return value
  }
  return null
}

/** The package owning the focused window, per the window manager. */
function focusedPackage() {
  const m = adb(['shell', 'dumpsys', 'window'], { allowFail: true }).match(
    /mCurrentFocus=Window\{\S+ \S+ ([^\s/}]+)/,
  )
  return m ? m[1] : null
}

/** Parse `uiautomator dump` into flat nodes with parsed bounds. */
function dumpNodes() {
  // Cleared first: `uiautomator dump` is allowed to fail (it does, transiently,
  // while a window is animating), and the `cat` that follows cannot tell a
  // fresh dump from the previous poll's leftover. Reading a stale tree here
  // would report the last screen as if it were this one.
  adb(['shell', 'rm', '-f', DUMP_PATH], { allowFail: true })
  adb(['shell', 'uiautomator', 'dump', DUMP_PATH], { allowFail: true })
  const xml = adb(['shell', 'cat', DUMP_PATH], { allowFail: true })
  const nodes = []
  for (const raw of xml.matchAll(/<node\b[^>]*>/g)) {
    const tag = raw[0]
    const attr = (name) => tag.match(new RegExp(`${name}="([^"]*)"`))?.[1] ?? ''
    const b = /** @type {[string, string, string, string, string] | null} */ (
      tag.match(/bounds="\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]"/)
    )
    nodes.push({
      cls: attr('class'),
      desc: attr('content-desc'),
      text: attr('text'),
      pkg: attr('package'),
      bounds: b
        ? { left: +b[1], top: +b[2], right: +b[3], bottom: +b[4] }
        : { left: 0, top: 0, right: 0, bottom: 0 },
    })
  }
  return nodes
}

const area = (r) => Math.max(0, r.right - r.left) * Math.max(0, r.bottom - r.top)

function findControl(nodes, label) {
  return nodes.find((n) => (n.desc || n.text).trim() === label && area(n.bounds) > 0) ?? null
}

function requireControl(nodes, label) {
  const control = findControl(nodes, label)
  if (control === null) fail(`no '${label}' button is on the screen`)
  return control
}

function drawerIsOpen(nodes) {
  return nodes.some((n) => area(n.bounds) > 0 && DRAWER_MARKERS.includes((n.text || n.desc).trim()))
}

function findDismiss(nodes) {
  return (
    nodes.find(
      (n) => FIRST_RUN_DISMISS.includes((n.text || n.desc).trim()) && area(n.bounds) > 0,
    ) ?? null
  )
}

/**
 * Cap on `dismissOnboarding` invocations within one `waitForApp` run.
 *
 * Onboarding dialogs can legitimately stack (the welcome, then space
 * onboarding), but that is at most two or three taps, not an open-ended
 * number. Without a cap, a node whose text is a dismiss label but that is
 * NOT actually dismissable (e.g. covered by something else, or a real bug
 * that re-shows the same dialog) gets tapped on every non-clean poll for the
 * whole `READY_TIMEOUT_MS` window — roughly 53 injected taps at the default
 * 750ms cadence — and the eventual failure message said a dialog "was
 * dismissed", past tense, as if that succeeded. This cap turns that into a
 * small, bounded, and honestly-reported loop instead.
 */
const MAX_DISMISS_TAPS = 5

/** Tap a first-run onboarding dialog away, if one is up. Returns true if it tapped. */
function dismissOnboarding(nodes) {
  const btn = findDismiss(nodes)
  if (!btn) return false
  const cx = Math.round((btn.bounds.left + btn.bounds.right) / 2)
  const cy = Math.round((btn.bounds.top + btn.bounds.bottom) / 2)
  console.log(
    `dismissing a first-run dialog: '${(btn.text || btn.desc).trim()}' at (${cx}, ${cy}) …`,
  )
  adb(['shell', 'input', 'tap', String(cx), String(cy)])
  return true
}

/**
 * Wait until the app is settled on its own chrome with nothing modal over it.
 *
 * "The hamburger is in the tree" is necessary but NOT sufficient: the welcome
 * dialog opens from an effect a tick after the header renders, so a single
 * clean read can be taken in the gap before it appears. The tap then lands on
 * the dialog's overlay, dismisses it, and the drawer never opens — a real
 * failure of the test, reported as a failure of the app. Requiring two
 * CONSECUTIVE clean reads is what closes that window; one is a snapshot, two
 * spanning a poll interval is a state.
 */
async function waitForApp(label) {
  const deadline = Date.now() + READY_TIMEOUT_MS
  let nodes = []
  let clean = 0
  let dismissTaps = 0
  while (Date.now() < deadline) {
    nodes = dumpNodes()
    if (findControl(nodes, label) && !findDismiss(nodes)) {
      clean += 1
      if (clean >= 2) return nodes
    } else {
      clean = 0
      // Onboarding dialogs can stack (the welcome, then space
      // onboarding), so this keeps clearing them rather than clearing one and
      // giving up — but only up to MAX_DISMISS_TAPS; see its comment.
      if (dismissTaps < MAX_DISMISS_TAPS && dismissOnboarding(nodes)) dismissTaps += 1
    }
    await new Promise((r) => setTimeout(r, POLL_MS))
  }
  // Distinguish "the app is broken" from "something is standing in front of
  // it". A window owned by another package — the platform's 16 KB-alignment
  // warning for debuggable builds, a permission prompt, an ANR — hides the
  // app's whole hierarchy from `uiautomator dump` AND eats every injected tap.
  // Reporting that as "the app never rendered a control" sends the reader off
  // to debug an app that is working fine, which cost real time here.
  const front = focusedPackage()
  if (front && front !== PKG) {
    const dialogText = nodes
      .map((n) => (n.text || n.desc).trim())
      .filter(Boolean)
      .slice(0, 6)
      .join(' | ')
    fail(
      `a window owned by '${front}' is in front of the app`,
      [
        `  it is hiding the app's hierarchy and swallowing injected taps.`,
        dialogText ? `  what it says: ${dialogText}` : '',
        '',
        `  Dismiss it on the device and re-run. If it is the platform's`,
        `  "Android app compatibility" warning, it only appears for DEBUGGABLE`,
        '  builds on a real device — "Don\'t show again" retires it for good.',
      ]
        .filter(Boolean)
        .join('\n'),
    )
  }
  // Be explicit that the thing we searched for is a copy, not a binding. This
  // message fires for a broken app AND for a perfectly healthy app whose label
  // this script no longer knows, and only one of those is worth debugging.
  const locale = deviceLocale()
  const looksEnglish = locale ? /^en([-_]|$)/i.test(locale) : true
  const onScreen = nodes
    .filter((n) => area(n.bounds) > 0)
    .map((n) => (n.text || n.desc).trim())
    .filter(Boolean)
  fail(
    `the app never settled on a '${label}' control within ${READY_TIMEOUT_MS / 1000}s`,
    [
      `  focused window: ${front ?? 'unreadable'}; last dump: ${nodes.length} node(s)`,
      onScreen.length > 0
        ? `  on screen: ${onScreen.slice(0, 15).join(' | ')}`
        : '  on screen: no labelled node (an empty dump means the WebView exposed no accessibility tree)',
      dismissTaps === 0
        ? `  no first-run dialog (${FIRST_RUN_DISMISS.join(', ')}) was seen or tapped.`
        : dismissTaps >= MAX_DISMISS_TAPS
          ? `  a first-run dismiss node was tapped ${dismissTaps} times (the cap) without ever` +
            `\n  clearing — this looks like a node that is tapped in a loop, not a dialog` +
            '\n  that was dismissed. Check whether it is actually reachable/dismissable.'
          : `  a first-run dialog was tapped ${dismissTaps} time(s) but the app still never settled.`,
      '',
      `  BEFORE debugging the app: '${label}' is its ENGLISH label; running on a`,
      '  non-English device produces this exact message with a healthy app.',
      locale
        ? `  device locale: ${locale}${
            looksEnglish ? '' : ' — NOT English, which alone explains this failure.'
          }`
        : '  device locale: unreadable (getprop returned nothing).',
    ].join('\n'),
  )
}

const fmt = (r) => `[${r.left},${r.top}][${r.right},${r.bottom}]`

function assertInsideSafeRect(what, bounds, safe) {
  const bad =
    bounds.top < safe.top ||
    bounds.bottom > safe.bottom ||
    bounds.left < safe.left ||
    bounds.right > safe.right
  if (bad) {
    fail(
      `${what} overlaps a system bar`,
      [
        `  ${what} bounds: ${fmt(bounds)}`,
        `  system-bar safe rect: ${fmt(safe)}`,
        '',
        '  The app window is laid out edge-to-edge and nothing insets it, so app',
        '  content is drawn under the status/navigation bar. The status bar window',
        '  is above the app in the z-order, so it also eats touches in its strip.',
        '  See src-tauri/gen/android/app/src/main/java/com/agaric/app/MainActivity.kt.',
      ].join('\n'),
    )
  }
  console.log(`✓ ${what} is inside the safe rect ${fmt(safe)} (bounds ${fmt(bounds)})`)
}

/**
 * Slack for the fills-the-rect check below. `safe` comes from `dumpsys
 * window` and `bounds` from `uiautomator dump` — two distinct `adb shell`
 * calls, not one atomic snapshot — so a pixel or two of drift between them is
 * expected, not a bug.
 */
const FILL_TOLERANCE_PX = 2

/**
 * `assertInsideSafeRect` proves a view does not overlap a system bar; it says
 * nothing about whether the view actually reaches every edge of the space
 * available to it. A webview whose layout collapsed to a small rect well
 * inside the safe area passes that containment check trivially — assertion 3
 * (the tap) then fails too in practice, but its message blames touch
 * consumption, which sends the reader looking for an overlapping view instead
 * of at the layout. This asserts the positive claim instead: the webview's
 * bounds actually reach the safe rect's edges, not just stay inside them.
 *
 * Only meaningful for the webview — nothing else in this script is expected
 * to fill the whole safe area, and in particular the hamburger button should
 * not.
 *
 * Only edges the system actually constrains (a FINITE `safe` value) are
 * checked. An axis with no system-bar source at all — typically left/right on
 * a phone with no side cutout, see `readSafeRect` — has no independently-known
 * "true" edge to compare against without trusting a second, unverified
 * display-size source, so it is left unchecked rather than guessed at. In
 * practice the edges that matter for #4301 (top/bottom: a status bar and a
 * nav/gesture bar are essentially always present) are exactly the ones this
 * can check.
 */
function assertFillsSafeRect(what, bounds, safe) {
  const misses = Object.keys(safe).filter(
    (edge) =>
      Number.isFinite(safe[edge]) && Math.abs(bounds[edge] - safe[edge]) > FILL_TOLERANCE_PX,
  )
  if (misses.length > 0) {
    fail(
      `${what} does not fill the safe rect`,
      [
        `  ${what} bounds: ${fmt(bounds)}`,
        `  safe rect: ${fmt(safe)}`,
        `  mismatched edge(s): ${misses.join(', ')}`,
        '',
        '  The webview is inside the safe area but smaller than it on at least',
        '  one constrained edge — a collapsed or mis-measured layout, not a bar',
        '  overlap. If assertion 3 also fails, that is a symptom of this, not an',
        '  independent cause.',
      ].join('\n'),
    )
  }
  console.log(`✓ ${what} fills the safe rect on every constrained edge`)
}

// ── main ─────────────────────────────────────────────────────────────

const USAGE =
  'usage: node scripts/android-e2e-safe-area.mjs [--apk <path>] [--serial <id>] [--pkg <id>]'

/**
 * Read `--flag <value>`, or null if the flag is absent.
 *
 * The guard is the point. A flag passed as the last argv element, or followed
 * by another flag, used to yield `undefined` and sail on: `--pkg` alone became
 * `am start -n undefined/com.agaric.app.MainActivity`, which adb reports as an
 * activity-not-found deep inside the run instead of as the typo it is.
 */
function argValue(argv, flag) {
  const at = argv.indexOf(flag)
  if (at === -1) return null
  const value = argv[at + 1]
  if (value === undefined || value.startsWith('--')) {
    fail(
      `${flag} needs a value`,
      `  got: ${value === undefined ? '(end of arguments)' : value}\n  ${USAGE}`,
    )
  }
  return value
}

async function main() {
  const argv = process.argv.slice(2)
  const apk = argValue(argv, '--apk')
  const serialArg = argValue(argv, '--serial') ?? process.env['ANDROID_SERIAL'] ?? null
  PKG = argValue(argv, '--pkg') ?? PKG

  SERIAL = resolveSerial(serialArg)
  console.log(`device: ${SERIAL}`)

  if (apk) {
    if (!existsSync(apk)) fail(`APK not found: ${apk}`)
    console.log(`installing ${apk} …`)
    adb(['install', '-r', '-d', apk])
  }

  if (/mDreamingLockscreen=true/.test(adb(['shell', 'dumpsys', 'window'], { allowFail: true }))) {
    fail('the device is locked', 'unlock it and re-run — a locked device shows no app window.')
  }

  adb(['shell', 'am', 'force-stop', PKG])
  adb(['shell', 'am', 'start', '-n', `${PKG}/${ACTIVITY_CLASS}`])

  await waitForApp(MENU_LABEL)
  // The welcome's button leaves the caret in the first line, and the bottom bar is away while typing.
  adb(['shell', 'input', 'keyevent', KEYCODE_ESCAPE])
  let nodes = await waitForApp(CAPTURE_LABEL)

  const { safe } = readSafeRect()
  console.log(`system-bar safe rect: ${fmt(safe)}`)
  // `safe.top` defaults to 0 and `safe.bottom` defaults to `Infinity` when no
  // source constrains that edge (see `readSafeRect`), so "no vertical inset at
  // all" — the case this test fundamentally needs NOT to be true, since it's
  // built around a status bar (top) and a nav/gesture bar (bottom) — is
  // exactly the case where neither default moved. Left/right are not part of
  // this check: most phones have no side inset at all, and that is fine.
  if (safe.top === 0 && !Number.isFinite(safe.bottom)) {
    fail(
      'the device reports no system-bar insets at all',
      'nothing to assert — this test needs a device that shows a status/navigation bar.',
    )
  }

  // 1. The webview itself must be inset. Take the largest webview node: the
  //    hierarchy nests one inside the other.
  const webview = nodes
    .filter((n) => n.cls === 'android.webkit.WebView' && n.pkg === PKG)
    .toSorted((a, b) => area(b.bounds) - area(a.bounds))[0]
  if (!webview) fail('no android.webkit.WebView node found in the app hierarchy')
  assertInsideSafeRect('the webview', webview.bounds, safe)
  assertFillsSafeRect('the webview', webview.bounds, safe)

  // 2. …and so must the controls the user is trying to hit, at the top and at the foot.
  const menu = requireControl(nodes, MENU_LABEL)
  assertInsideSafeRect(`the '${MENU_LABEL}' button`, menu.bounds, safe)
  const capture = requireControl(nodes, CAPTURE_LABEL)
  assertInsideSafeRect(`the bottom bar's '${CAPTURE_LABEL}' button`, capture.bounds, safe)

  // 3. The geometry can be right while the tap still goes nowhere. Prove it.
  if (drawerIsOpen(nodes)) {
    fail(
      'the nav drawer was already open before the tap',
      'this test cannot distinguish a working tap from a pre-open drawer.',
    )
  }
  const cx = Math.round((menu.bounds.left + menu.bounds.right) / 2)
  const cy = Math.round((menu.bounds.top + menu.bounds.bottom) / 2)
  console.log(`tapping the hamburger at (${cx}, ${cy}) …`)
  adb(['shell', 'input', 'tap', String(cx), String(cy)])

  const deadline = Date.now() + 8000
  let opened = false
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, POLL_MS))
    nodes = dumpNodes()
    if (drawerIsOpen(nodes)) {
      opened = true
      break
    }
  }
  if (!opened) {
    fail(
      'tapping the hamburger did not open the nav drawer',
      [
        `  tapped (${cx}, ${cy}); expected one of ${DRAWER_MARKERS.join(', ')} to appear.`,
        '',
        '  If the geometry assertions above passed, the touch is being consumed by',
        '  something drawn over the app rather than by a layout overlap.',
        '',
        '  Those markers are hardcoded English literals copied from `sidebar.settings`',
        '  and `bookmarks.title` in src/lib/i18n/sidebar.ts; renaming one there',
        '  produces this message with a drawer that opened correctly.',
      ].join('\n'),
    )
  }
  console.log('✓ the nav drawer opened')

  console.log('\n✓ android safe-area e2e passed')
}

// `fail()` cleans up before it exits; this covers the remaining two exits — a
// clean pass, and an unexpected throw out of `adb()`.
try {
  await main()
} finally {
  removeDump()
}
