#!/usr/bin/env node
// Android on-device check: a block typed into today's journal survives
// `am force-stop` and a relaunch (#6553), and the app opened again right after
// Back is still there.
//
// The launch smoke proves a release build boots; it never writes anything, so
// a build that boots but cannot persist would ship. This types a run-scoped
// marker into the journal, kills the process, starts it again and fails unless
// the marker is back in the accessibility tree, which after a cold start can
// only come from what the app wrote to disk.
//
// The strings it drives on are read from the English catalog
// (`android-ui-labels.mjs`); a non-English device fails this with a healthy app
// (the same caveat as `android-e2e-safe-area.mjs`).
//
// Run by `.github/workflows/android-launch-smoke.yml` after the launch smoke,
// which installs the APK. Needs one booted, unlocked device or emulator on adb.
//
// Usage: node scripts/android-e2e-persist.mjs

import {
  ACTIVITY,
  adb,
  appOnTop,
  fail,
  KEYCODE_BACK,
  KEYCODE_ESCAPE,
  PKG,
  pidOf,
  sleep,
  tap,
  waitFor,
} from './android-device.mjs'
import { english } from './android-ui-labels.mjs'

/** `t('action.addBlock')`: on a fresh day it focuses the day's empty seed block. */
const ADD_BLOCK = english('action.addBlock')
/**
 * Held between leaving the editor and the kill. The blur's save is an IPC with
 * nothing on screen to say it landed, and this also outlasts the draft
 * autosave's debounce (`DRAFT_DEBOUNCE_MS` in `src/hooks/useDraftAutosave.ts`),
 * so either save path has run.
 */
const SETTLE_MS = 5000
/**
 * Back on the journal used to finish the activity and end the process, and a
 * launch inside that exit showed the app for a moment and then closed it. The
 * first Back after a launch can be spent inside the web view, so Back repeats
 * until the app leaves the screen, at most this many times.
 */
const MAX_BACKS = 5
const BACK_SETTLE_MS = 300
/** Longer than that exit took on a Pixel 8, so a dying process is gone by then. */
const AFTER_RELAUNCH_MS = 5000

async function main() {
  const marker = `agaricpersist${Date.now()}`
  const withMarker = (nodes) => nodes.find((n) => n.label.includes(marker))

  adb(['wait-for-device'])
  adb(['shell', 'am', 'force-stop', PKG])
  adb(['shell', 'am', 'start', '-W', '-n', ACTIVITY])

  // A seed block that opened in its editor is left first, so "Add block" is
  // the one way in, whichever state the journal started in.
  await waitFor(`the journal never showed '${ADD_BLOCK}'`, (nodes) =>
    nodes.find((n) => n.label === ADD_BLOCK),
  )
  adb(['shell', 'input', 'keyevent', KEYCODE_ESCAPE])
  tap(
    await waitFor(`'${ADD_BLOCK}' did not come back after leaving the editor`, (nodes) =>
      nodes.find((n) => n.label === ADD_BLOCK),
    ),
  )
  adb(['shell', 'input', 'text', marker])
  await waitFor(`the typed '${marker}' never appeared on screen`, withMarker)
  adb(['shell', 'input', 'keyevent', KEYCODE_ESCAPE])
  await sleep(SETTLE_MS)
  console.log(`typed '${marker}' into today's journal`)

  adb(['shell', 'am', 'force-stop', PKG])
  for (let t = 0; t < 10 && pidOf(); t++) await sleep(1000)
  const survivor = pidOf()
  if (survivor) fail(`${PKG} pid ${survivor} was still running 10s after am force-stop`)

  adb(['shell', 'am', 'start', '-W', '-n', ACTIVITY])
  await waitFor(`'${marker}' was not on screen after a force-stop and relaunch`, withMarker)
  console.log(`OK: '${marker}' survived am force-stop and a relaunch`)

  const beforeBack = pidOf()
  // The marker is on screen: a miss means pidof or dumpsys cannot see the app,
  // and the loop below would pass without pressing Back.
  if (!beforeBack || !appOnTop()) fail(`pidof or dumpsys cannot see ${PKG} while it is on screen`)
  for (let n = 0; n < MAX_BACKS && appOnTop(); n++) {
    adb(['shell', 'input', 'keyevent', KEYCODE_BACK])
    await sleep(BACK_SETTLE_MS)
  }
  if (appOnTop()) fail(`the app was still on screen after ${MAX_BACKS} presses of Back`)
  adb(['shell', 'am', 'start', '-W', '-n', ACTIVITY])
  await sleep(AFTER_RELAUNCH_MS)
  const afterRelaunch = pidOf()
  if (afterRelaunch !== beforeBack) {
    fail(
      `Back ended the app's process: pid ${beforeBack} before Back, ` +
        `'${afterRelaunch || 'none'}' ${AFTER_RELAUNCH_MS / 1000}s after the relaunch`,
    )
  }
  await waitFor(`'${marker}' was not on screen after Back and a relaunch`, withMarker)
  console.log(`OK: the app opened again right after Back, in the same process`)
}

await main()
