// Driving the installed app over adb, for the on-device checks that
// `android-launch-smoke.yml` runs: what is on its screen, taps, and its process.

import { execFileSync } from 'node:child_process'
import { existsSync, writeSync } from 'node:fs'
import { join } from 'node:path'

import { english } from './android-ui-labels.mjs'

export const PKG = 'com.agaric.app'
export const ACTIVITY = `${PKG}/${PKG}.MainActivity`
/** Android's own keyboard. */
export const KEYBOARD = 'com.android.inputmethod.latin'
/**
 * `t('welcome.getStarted')` and `t('gestures.coachmark.dismiss')`: a fresh install
 * opens on the modal welcome dialog, and the first line written brings the gestures.
 */
const FIRST_RUN_DISMISS = new Set([
  english('welcome.getStarted'),
  english('gestures.coachmark.dismiss'),
])
const DUMP_PATH = '/sdcard/agaric-e2e.xml'
const READY_TIMEOUT_MS = 40_000
const POLL_MS = 750
export const KEYCODE_ESCAPE = '111'
export const KEYCODE_HOME = '3'
export const KEYCODE_BACK = '4'
export const KEYCODE_TAB = '61'
export const KEYCODE_ENTER = '66'
export const KEYCODE_MOVE_HOME = '122'
export const KEYCODE_SLEEP = '223'
export const KEYCODE_WAKEUP = '224'
/** Longer than the hold that opens a block's menu (`LONG_PRESS_DELAY` in `src/lib/touch-press.ts`). */
const HOLD_MS = 900

function resolveAdb() {
  const home = process.env['ANDROID_HOME']
  const sdkAdb = home ? join(home, 'platform-tools', 'adb') : ''
  return sdkAdb && existsSync(sdkAdb) ? sdkAdb : 'adb'
}

const ADB = resolveAdb()

const OUTPUT = { maxBuffer: 64 * 1024 * 1024 }

export function adb(args, { allowFail = false } = {}) {
  try {
    return execFileSync(ADB, args, { ...OUTPUT, encoding: 'utf8' })
  } catch (err) {
    if (allowFail) return ''
    const { stderr, message } = /** @type {Error & { stderr?: string }} */ (err)
    throw new Error(`adb ${args.join(' ')} failed: ${stderr || message}`, { cause: err })
  }
}

/**
 * Sync write so the message lands before `process.exit` (see android-e2e-safe-area.mjs).
 * @returns {never}
 */
export function fail(message, detail) {
  writeSync(2, `\n::error::${message}\n`)
  if (detail) writeSync(2, `${detail}\n`)
  process.exit(1)
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * The on-screen nodes of the app, or of the package `of`, in a fresh
 * `uiautomator dump`; other packages are dropped, so a keyboard's suggestion
 * strip echoing the marker cannot pass.
 * The previous dump is removed first, so a dump that fails reads as an empty
 * screen, which every caller treats as "not found", never as a stale pass.
 */
export function dumpNodes(of = PKG) {
  adb(['shell', 'rm', '-f', DUMP_PATH], { allowFail: true })
  // The keyboard is a window beside the app's, which alone is dumped otherwise.
  const windows = of === KEYBOARD ? ['--windows'] : []
  adb(['shell', 'uiautomator', 'dump', ...windows, DUMP_PATH], { allowFail: true })
  const xml = adb(['shell', 'cat', DUMP_PATH], { allowFail: true })
  adb(['shell', 'rm', '-f', DUMP_PATH], { allowFail: true })
  const nodes = []
  for (const [tag] of xml.matchAll(/<node\b[^>]*>/g)) {
    const attr = (name) => tag.match(new RegExp(`${name}="([^"]*)"`))?.[1] ?? ''
    const b = /** @type {[string, string, string, string, string] | null} */ (
      tag.match(/bounds="\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]"/)
    )
    if (attr('package') !== of || !b || +b[3] <= +b[1] || +b[4] <= +b[2]) continue
    nodes.push({
      label: (attr('text') || attr('content-desc'))
        // The dump writes an emoji by its number.
        .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
        .replaceAll('&amp;', '&')
        .trim(),
      id: attr('resource-id'),
      enabled: attr('enabled') === 'true',
      /** The field a key goes to. */
      typing: attr('class') === 'android.widget.EditText' && attr('focused') === 'true',
      left: +b[1],
      top: +b[2],
      bottom: +b[4],
      x: Math.round((+b[1] + +b[3]) / 2),
      y: Math.round((+b[2] + +b[4]) / 2),
    })
  }
  return nodes
}

export function tap(node) {
  adb(['shell', 'input', 'tap', String(node.x), String(node.y)])
}

/** Press on `node` without moving. */
export function hold({ x, y }) {
  adb(['shell', 'input', 'swipe', ...[x, y, x, y, HOLD_MS].map(String)])
}

function screenText(nodes, of) {
  const labels = nodes.map((n) => n.label).filter(Boolean)
  return labels.length > 0
    ? labels.slice(0, 40).join(' | ')
    : `(no node of ${of} in the accessibility dump)`
}

/** Finds the node named `label`. */
export const labelled = (label) => (nodes) => nodes.find((n) => n.label === label)

/** Finds a button of Android's own, `name` in lower case: some are written in capitals. */
export const button = (name) => (nodes) => nodes.find((n) => n.label.toLowerCase() === name)

/**
 * Poll until `found(nodes)` returns a node of the app, or of the package `of`,
 * tapping a first-run dialog away on the way. Returns the node, or fails with
 * what was on screen.
 */
export async function waitFor(what, found, of = PKG) {
  const deadline = Date.now() + READY_TIMEOUT_MS
  let nodes = []
  while (Date.now() < deadline) {
    nodes = dumpNodes(of)
    const hit = found(nodes)
    if (hit) return hit
    const dismiss = nodes.find((n) => FIRST_RUN_DISMISS.has(n.label))
    if (dismiss) tap(dismiss)
    await sleep(POLL_MS)
  }
  fail(`${what} within ${READY_TIMEOUT_MS / 1000}s`, `  on screen: ${screenText(nodes, of)}`)
}

/** `waitFor`, scrolling the page down until the node is on screen. */
export function scrollTo(what, found) {
  const [, width, height] = /** @type {[string, string, string]} */ (
    adb(['shell', 'wm', 'size']).match(/(\d+)x(\d+)/)
  )
  const swipe = [+width / 2, +height * 0.7, +width / 2, +height * 0.35, 600]
  return waitFor(what, (nodes) => {
    const hit = found(nodes)
    // A node under the bottom bar takes no tap.
    if (hit && hit.y < +height * 0.8) return hit
    adb(['shell', 'input', 'swipe', ...swipe.map((n) => String(Math.round(n)))])
  })
}

/** From the journal, open Settings on `tab`. */
export async function openSettings(tab) {
  const [menu, settings] = [english('sidebar.openMenu'), english('sidebar.settings')]
  tap(await waitFor('no menu button', labelled(menu)))
  tap(await waitFor(`the menu never showed '${settings}'`, labelled(settings)))
  // A phone opens them on the tab they were left on.
  const back = english('settings.backToSections')
  const shown = await waitFor(
    'Settings did not open',
    (nodes) => labelled(back)(nodes) ?? labelled(english('settings.tabGeneral'))(nodes),
  )
  if (shown.label === back) tap(shown)
  tap(await scrollTo(`Settings never showed '${tab}'`, labelled(tab)))
}

/** The screen's colours: `at(x, y)` is `[r, g, b]` of that pixel. */
export function screenshot() {
  // The emulator can hang up on adb in the middle of a picture, or before it, several times in a row.
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    let raw
    try {
      raw = execFileSync(ADB, ['exec-out', 'screencap'], OUTPUT)
    } catch {
      try {
        execFileSync(ADB, ['wait-for-device'], { timeout: 60_000 })
      } catch {
        fail('the device did not come back within a minute')
      }
      continue
    }
    // Width, height, pixel format and colour space, then RGBA.
    if (raw.length < 16) continue
    const [width, height] = [raw.readUInt32LE(0), raw.readUInt32LE(4)]
    if (raw.length < 16 + width * height * 4) continue
    const at = (x, y) => [...raw.subarray(16 + (y * width + x) * 4).subarray(0, 3)]
    return { width, height, at }
  }
  return fail('screencap gave no whole picture')
}

export function pidOf() {
  return adb(['shell', 'pidof', PKG], { allowFail: true }).trim()
}

export function appOnTop() {
  const activities = adb(['shell', 'dumpsys', 'activity', 'activities'], { allowFail: true })
  return new RegExp(`ResumedActivity[:=].*${PKG.replaceAll('.', '\\.')}/`).test(activities)
}
