#!/usr/bin/env node
// Android on-device check: *Restore and restart* (Settings › Data) brings
// Agaric back in front in a new process, with the daily snapshot in place.
//
// A restore is applied at the next start, so the process has to go, and what
// ends it has to have Android start the app again. Only a device shows both.
//
// The app takes its first snapshot about a minute after its first start, so
// this waits for one where the scripts before it were quick.
//
// Run by `.github/workflows/android-launch-smoke.yml` after the launch smoke,
// which installs the APK. Needs one booted, unlocked device or emulator on adb.
//
// Usage: node scripts/android-e2e-restart.mjs

import {
  ACTIVITY,
  adb,
  appOnTop,
  fail,
  KEYCODE_ESCAPE,
  labelled,
  openSettings,
  PKG,
  pidOf,
  scrollTo,
  sleep,
  tap,
  waitFor,
} from './android-device.mjs'
import { english } from './android-ui-labels.mjs'

const ADD_BLOCK = english('action.addBlock')
const DATA_TAB = english('settings.tabData')
const LAST_SNAPSHOT = english('data.snapshotLast').split('{{')[0]
const NO_SNAPSHOT = english('data.snapshotNone')
const RESTORE = english('data.snapshotRestoreButton')
const CONFIRM = english('data.snapshotRestoreConfirm')
const SNAPSHOT_TIMEOUT_MS = 150_000
const RESTART_TIMEOUT_MS = 30_000
/** The save on leaving the editor shows nothing to wait for. */
const SETTLE_MS = 5000

const start = () => adb(['shell', 'am', 'start', '-W', '-n', ACTIVITY, '-a', `${PKG}.action.today`])

async function openRestore() {
  start()
  await waitFor(`the journal never showed '${ADD_BLOCK}'`, labelled(ADD_BLOCK))
  await openSettings(DATA_TAB)
  return scrollTo(`Settings never showed '${RESTORE}'`, labelled(RESTORE))
}

async function main() {
  const marker = `agaricrestart${Date.now()}`
  const withMarker = (nodes) => nodes.find((n) => n.label.includes(marker))

  adb(['wait-for-device'])
  adb(['shell', 'am', 'force-stop', PKG])

  // The row reads the last snapshot once, when it opens.
  const deadline = Date.now() + SNAPSHOT_TIMEOUT_MS
  for (;;) {
    await openRestore()
    const taken = await waitFor('the snapshot row said nothing about the last one', (nodes) =>
      nodes.find((n) => n.label.includes(LAST_SNAPSHOT) || n.label.includes(NO_SNAPSHOT)),
    )
    if (!taken.label.includes(NO_SNAPSHOT)) break
    if (Date.now() > deadline) fail('the app took no daily snapshot')
    await sleep(10_000)
  }

  start()
  tap(await waitFor(`the journal never showed '${ADD_BLOCK}'`, labelled(ADD_BLOCK)))
  adb(['shell', 'input', 'text', marker])
  await waitFor(`the typed '${marker}' never appeared on screen`, withMarker)
  adb(['shell', 'input', 'keyevent', KEYCODE_ESCAPE])
  await sleep(SETTLE_MS)

  tap(await openRestore())
  const before = pidOf()
  tap(await waitFor(`'${RESTORE}' never offered '${CONFIRM}'`, labelled(CONFIRM)))

  const restartBy = Date.now() + RESTART_TIMEOUT_MS
  while (Date.now() < restartBy && (pidOf() === before || !pidOf() || !appOnTop())) await sleep(500)
  const after = pidOf()
  if (!after || !appOnTop()) {
    fail(
      `'${CONFIRM}' closed the app and it did not come back within ${RESTART_TIMEOUT_MS / 1000}s: ` +
        `pid ${before} before, '${after || 'none'}' after`,
    )
  }
  if (after === before) fail(`'${CONFIRM}' did not end the process: pid ${before} before and after`)
  // It opens on Settings, where it was.
  start()
  await waitFor(`the journal never showed '${ADD_BLOCK}' after the restart`, (nodes) => {
    if (withMarker(nodes)) fail(`'${marker}', typed after the snapshot, was still there`)
    return labelled(ADD_BLOCK)(nodes)
  })
  console.log(`OK: '${CONFIRM}' brought the app back in a new process, with the snapshot in place`)
}

await main()
