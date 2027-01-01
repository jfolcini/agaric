#!/usr/bin/env node
// Android on-device check of the ways into the app besides its icon (#7613):
// the three shortcuts behind a long press on the icon, the quick settings tile,
// and *Agaric* in another app's text selection menu and share sheet.
//
// The launcher, the selection menu and the share sheet are other apps' UI, so
// this starts what they start: the intents `dumpsys shortcut` lists, and, from
// the app `build-for-result-apk.sh` makes, `ACTION_PROCESS_TEXT` and
// `ACTION_SEND` for a result (#8267).
// It fails unless each one opens the right thing with the app closed, behind
// another app and in front, the tile from a locked phone too, a running app keeps
// its process and the text being typed, and an activity Android rebuilds does not
// repeat the entry it was started with.
//
// The strings it drives on are read from the English catalogs; see
// `android-e2e-persist.mjs`.
//
// Run by `.github/workflows/android-launch-smoke.yml` after the launch smoke,
// which installs the APK. Needs one booted, unlocked device or emulator on adb,
// with no screen lock: it sets a PIN and takes it away again.
//
// Usage: node scripts/android-e2e-entry-points.mjs <for-result.apk>

import {
  ACTIVITY,
  adb,
  appOnTop,
  fail,
  KEYCODE_BACK,
  KEYCODE_ENTER,
  KEYCODE_ESCAPE,
  KEYCODE_HOME,
  KEYCODE_SLEEP,
  KEYCODE_WAKEUP,
  labelled,
  PKG,
  pidOf,
  sleep,
  tap,
  waitFor,
} from './android-device.mjs'
import { english } from './android-ui-labels.mjs'

const ADD_BLOCK = english('action.addBlock')
/** Quick capture's submit button: the floating button carries the sheet's title. */
const CAPTURE = english('quickCapture.saveButton')
/** The button to the full search, in *All pages*; *This page* has none. */
const FULL_SEARCH = english('searchSheet.escalateLabel')
const MENU = english('sidebar.openMenu')
const PAGES = english('sidebar.pages')
/** The shortcuts in the order the launcher lists them. */
const SHORTCUTS = [
  { label: english('launcherShortcut.newNote'), opens: 'capture' },
  { label: english('journal.today'), opens: 'today' },
  { label: english('sidebar.search'), opens: 'search' },
]
/** The tile's name, in the phone's language: `quick_capture_tile.xml`. */
const TILE_NAME = 'Quick capture'
/** What another app hands over: the name here, the action and where it puts the text. */
const TEXT_ENTRIES = [
  ['selected', 'android.intent.action.PROCESS_TEXT', 'android.intent.extra.PROCESS_TEXT'],
  ['shared', 'android.intent.action.SEND', 'android.intent.extra.TEXT'],
]
const FOR_RESULT = 'com.agaric.forresult/.ForResultActivity'
const TILE = `${PKG}/.QuickCaptureTileService`
/** `Intent.FLAG_ACTIVITY_CLEAR_TASK`: it would destroy the running app and the text in it. */
const FLAG_ACTIVITY_CLEAR_TASK = 0x8000
/** The first bind starts the app's process. */
const TILE_TIMEOUT_MS = 20_000
const KEYBOARD_TIMEOUT_MS = 10_000
const PIN = '1234'
const LOCK_TIMEOUT_MS = 20_000
/** The phone opens no panel while it wakes. */
const WAKE_MS = 2000
/** Long enough after Home for the activity to stop, so `am kill` takes the process. */
const BACKGROUND_MS = 3000
/** Chromium writes what the page stored, here that it was welcomed, a few seconds later. */
const STORED_MS = 6000

/** What each entry must put on screen. */
const OPENED = {
  capture: labelled(CAPTURE),
  today: labelled(ADD_BLOCK),
  search: labelled(FULL_SEARCH),
}

/** The app's launcher shortcuts from `dumpsys shortcut`, by rank. */
function publishedShortcuts() {
  const dump = adb(['shell', 'dumpsys', 'shortcut'])
  const shortcuts = dump
    .split('ShortcutInfo {')
    .slice(1)
    .filter((entry) => entry.includes(`packageName=${PKG}\n`) || entry.includes(`${PKG}/`))
    .map((entry) => ({
      label: /shortLabel=(.*?), resId=/.exec(entry)?.[1],
      rank: Number(/rank=(\d+)/.exec(entry)?.[1]),
      action: /act=(\S+)/.exec(entry)?.[1],
      flags: Number(/flg=(0x[0-9a-f]+)/.exec(entry)?.[1] ?? 0),
    }))
    .toSorted((a, b) => a.rank - b.rank)
  return { dump, shortcuts }
}

function start(...args) {
  const out = adb(['shell', 'am', 'start', '-W', ...args])
  if (/^Error/m.test(out)) fail(`am start ${args.join(' ')} failed`, out)
}

/** Started again each time: an activity already there would not start Agaric again. */
const startForResult = (...args) => adb(['shell', 'am', 'start', '-S', '-n', FOR_RESULT, ...args])
const startAction = (action) => start('-n', ACTIVITY, '-a', action)
const openFromIcon = () =>
  start(
    '-n',
    ACTIVITY,
    '-a',
    'android.intent.action.MAIN',
    '-c',
    'android.intent.category.LAUNCHER',
  )

async function stop() {
  adb(['shell', 'am', 'force-stop', PKG])
  for (let t = 0; t < 10 && pidOf(); t++) await sleep(1000)
  if (pidOf()) fail(`${PKG} was still running 10s after am force-stop`)
}

async function goHome() {
  adb(['shell', 'input', 'keyevent', KEYCODE_HOME])
  for (let t = 0; t < 10 && appOnTop(); t++) await sleep(500)
  if (appOnTop()) fail('the app was still on screen after Home')
}

/** Android runs a tile only while the quick settings panel is open, and drops a click on it before. */
async function openTilePanel() {
  adb(['shell', 'cmd', 'statusbar', 'expand-settings'])
  const deadline = Date.now() + TILE_TIMEOUT_MS
  const running =
    /ServiceRecord\{[^}]*QuickCaptureTileService\b[^}]*\}(?:(?!ServiceRecord)[^])*?\n\s+app=ProcessRecord/
  while (!running.test(adb(['shell', 'dumpsys', 'activity', 'services', TILE]))) {
    if (Date.now() > deadline) fail('Android did not start the tile with the panel open')
    await sleep(500)
  }
}

async function waitForKeyguard(showing, otherwise) {
  const deadline = Date.now() + LOCK_TIMEOUT_MS
  while (
    !adb(['shell', 'dumpsys', 'activity', 'activities']).includes(`mKeyguardShowing=${showing}`)
  ) {
    if (Date.now() > deadline) fail(otherwise)
    await sleep(500)
  }
}

/** Lock the phone, and wake it on its lock screen. */
async function lock() {
  adb(['shell', 'input', 'keyevent', KEYCODE_SLEEP])
  await waitForKeyguard(true, 'the phone did not lock')
  adb(['shell', 'input', 'keyevent', KEYCODE_WAKEUP])
  await sleep(WAKE_MS)
}

/** Without the unlock, a tile that opens nothing would be this script's fault. */
async function enterPin() {
  // The PIN screen says it shows before its keys are there, and drops what is typed until then.
  await waitFor(
    'the tile on a locked phone did not ask for the PIN',
    labelled(PIN[0]),
    'com.android.systemui',
  )
  adb(['shell', 'input', 'text', PIN])
  adb(['shell', 'input', 'keyevent', KEYCODE_ENTER])
  await waitForKeyguard(false, 'the PIN did not unlock the phone')
}

/** What `dumpsys` says of the keyboard when it does not open, and nothing when it does. */
async function missingKeyboard() {
  const deadline = Date.now() + KEYBOARD_TIMEOUT_MS
  let dump = ''
  while (Date.now() < deadline) {
    dump = adb(['shell', 'dumpsys', 'input_method'])
    if (/mInputShown=true/.test(dump)) return undefined
    await sleep(500)
  }
  const shown = dump.split('\n').filter((line) => /InputShown|mServedView|mCurFocused/.test(line))
  return shown.join('\n')
}

async function expectKeyboard(label, when) {
  const missing = await missingKeyboard()
  if (missing !== undefined) fail(`'${label}' opened without the keyboard ${when}`, missing)
}

/** Close the sheet an entry opened and leave the journal for the Pages view, by the bottom bar. */
async function leaveForPages() {
  for (let n = 0; n < 5; n++) {
    const shown = await waitFor(
      `neither '${PAGES}' nor a sheet showed`,
      (nodes) => labelled(PAGES)(nodes) ?? OPENED.capture(nodes) ?? OPENED.search(nodes),
    )
    if (shown.label === PAGES) {
      tap(shown)
      await waitFor(`'${PAGES}' did not leave the journal`, (nodes) =>
        labelled(ADD_BLOCK)(nodes) ? undefined : labelled(MENU)(nodes),
      )
      return
    }
    adb(['shell', 'input', 'keyevent', KEYCODE_BACK])
    await sleep(500)
  }
  fail('Back did not close the open sheet')
}

async function main() {
  const apk = process.argv[2]
  if (!apk) fail('usage: android-e2e-entry-points.mjs <for-result.apk>')
  adb(['wait-for-device'])
  adb(['install', '-r', apk])
  // The emulator types through a hardware keyboard, which hides the on-screen one. That one is for
  // later: with it, the dump still has the first line open after Escape.
  const onScreenKeyboard = (on) =>
    adb(['shell', 'settings', 'put', 'secure', 'show_ime_with_hard_keyboard', on])
  onScreenKeyboard('0')
  // From an empty app: the blocks of earlier scripts push *Add block* under the bottom bar.
  adb(['shell', 'pm', 'clear', PKG])
  openFromIcon()
  // The welcome opens a line for writing, which hides the bottom bar.
  const typing = (nodes) => nodes.find((n) => n.typing)
  await waitFor('the welcome opened no line', typing)
  await waitFor('Escape did not close the line', (nodes) => {
    if (typing(nodes)) adb(['shell', 'input', 'keyevent', KEYCODE_ESCAPE])
    else return labelled(PAGES)(nodes)
  })
  await sleep(STORED_MS)
  onScreenKeyboard('1')

  const { dump, shortcuts } = publishedShortcuts()
  const labels = shortcuts.map((s) => s.label)
  if (labels.join('|') !== SHORTCUTS.map((s) => s.label).join('|')) {
    const at = dump.indexOf(`Package: ${PKG}`)
    fail(
      `the icon lists [${labels.join(', ')}], not [${SHORTCUTS.map((s) => s.label).join(', ')}]`,
      at < 0 ? `dumpsys shortcut has no entry for ${PKG}` : dump.slice(at, at + 4000),
    )
  }
  const clearing = shortcuts.find((s) => s.flags & FLAG_ACTIVITY_CLEAR_TASK)
  if (clearing) fail(`'${clearing.label}' starts with CLEAR_TASK, which restarts a running app`)
  console.log(`OK: the icon lists ${labels.join(', ')}`)

  for (const [i, { label, opens }] of SHORTCUTS.entries()) {
    const action = shortcuts[i]?.action
    await leaveForPages()
    await stop()
    startAction(action)
    await waitFor(`'${label}' with the app closed did not open ${opens}`, OPENED[opens])
    if (opens !== 'today') await expectKeyboard(label, 'with the app closed')

    for (const where of ['behind another app', 'in front']) {
      await leaveForPages()
      const pid = pidOf()
      if (where !== 'in front') await goHome()
      startAction(action)
      await waitFor(`'${label}' with the app ${where} did not open ${opens}`, OPENED[opens])
      if (opens !== 'today') await expectKeyboard(label, `with the app ${where}`)
      const after = pidOf()
      if (after !== pid) fail(`'${label}' ${where} restarted the app: pid ${pid} became ${after}`)
    }
    console.log(`OK: '${label}' opens ${opens} with the app closed, behind another and in front`)
  }

  adb(['shell', 'cmd', 'statusbar', 'add-tile', TILE])
  const pressTile = async (where) => {
    await leaveForPages()
    if (where === 'closed') await stop()
    if (where === 'behind another app') await goHome()
    await openTilePanel()
    adb(['shell', 'cmd', 'statusbar', 'click-tile', TILE])
    await waitFor(`the tile with the app ${where} did not open Quick capture`, OPENED.capture)
  }
  for (const where of ['closed', 'behind another app', 'in front']) {
    await pressTile(where)
    // Android hides the keyboard as the panel closes, now and then after the app asked for it:
    // only a second press without it is a fault.
    if ((await missingKeyboard()) !== undefined) {
      await pressTile(where)
      await expectKeyboard('the tile', `with the app ${where}`)
    }
  }
  console.log(
    'OK: the quick settings tile opens Quick capture with the app closed, behind another and in front',
  )

  adb(['shell', 'locksettings', 'set-pin', PIN])
  const clearPin = () => adb(['shell', 'locksettings', 'clear', '--old', PIN])
  // `fail` ends the process, where a `finally` does not run.
  process.once('exit', clearPin)
  for (const where of ['behind another app', 'closed']) {
    await leaveForPages()
    if (where === 'closed') await stop()
    else await goHome()
    await lock()
    await openTilePanel()
    // By touch: the tile's service can still run from before, and the panel drops a click sent
    // before it shows.
    tap(
      await waitFor(
        'the locked phone did not show the tile',
        labelled(TILE_NAME),
        'com.android.systemui',
      ),
    )
    await enterPin()
    await waitFor(
      `the tile on a locked phone, with the app ${where}, did not open Quick capture`,
      OPENED.capture,
    )
  }
  process.off('exit', clearPin)
  clearPin()
  adb(['shell', 'cmd', 'statusbar', 'remove-tile', TILE])
  console.log('OK: the tile opens Quick capture from the lock screen, after the PIN')

  // The activity Android rebuilds is handed the intent that first started it.
  const captureAction = shortcuts[0]?.action
  await stop()
  startAction(captureAction)
  await waitFor('Quick capture did not open', OPENED.capture)
  adb(['shell', 'input', 'keyevent', KEYCODE_BACK])
  await goHome()
  await sleep(BACKGROUND_MS)
  adb(['shell', 'am', 'kill', PKG])
  for (let t = 0; t < 10 && pidOf(); t++) await sleep(1000)
  if (pidOf()) fail('am kill left the process running, so the rebuilt activity was not checked')
  openFromIcon()
  // Anything but the sheet: the last view is not pinned here.
  await waitFor('the rebuilt activity showed no app', labelled(MENU))
  await sleep(BACKGROUND_MS)
  await waitFor('the rebuilt activity opened Quick capture again', labelled(MENU))
  console.log('OK: an activity Android rebuilt does not repeat its shortcut')

  const holding = (text) => (nodes) =>
    OPENED.capture(nodes) ? nodes.find((n) => n.label.includes(text)) : undefined
  for (const [name, action, extra] of TEXT_ENTRIES) {
    const closed = `${name}closed${Date.now()}`
    await stop()
    startForResult('-a', action, '-t', 'text/plain', '--es', extra, closed)
    await waitFor(`${name} text with the app closed did not open Quick capture`, holding(closed))
    await goHome()
    openFromIcon()
    // Not by the text: with the keyboard gone, Android 16's dump can leave out a field on screen.
    await waitFor(`the icon did not go back to the app ${name} text started`, OPENED.capture)

    const typed = `${name}typed${Date.now()}`
    const running = `${name}running${Date.now()}`
    startAction(shortcuts[1]?.action)
    tap(await waitFor(`the journal never showed '${ADD_BLOCK}'`, labelled(ADD_BLOCK)))
    await waitFor('the new block did not open for typing', typing)
    adb(['shell', 'input', 'text', typed])
    await waitFor(`the typed '${typed}' never appeared`, (nodes) =>
      nodes.find((n) => n.label.includes(typed)),
    )
    const pid = pidOf()
    await goHome()
    startForResult('-a', action, '-t', 'text/plain', '--es', extra, running)
    await waitFor(`${name} text did not open Quick capture in the running app`, holding(running))
    if (pidOf() !== pid) fail(`${name} text restarted the app: pid ${pid} became ${pidOf()}`)
    // The first Back can be spent on the keyboard.
    await waitFor(`'${typed}' was gone from the page under the sheet`, (nodes) => {
      const block = nodes.find((n) => n.label.includes(typed))
      if (!block) adb(['shell', 'input', 'keyevent', KEYCODE_BACK])
      return block
    })
    console.log(`OK: ${name} text opens Quick capture, with the app closed and over an open page`)
  }
}

await main()
