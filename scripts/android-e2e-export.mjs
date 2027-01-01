#!/usr/bin/env node
// Android on-device check: *Export this space* (Settings › Data) leaves one
// whole ZIP in the phone's Downloads, with the space's files in it, and the app
// is still running after it (#8341).
//
// The ZIP reaches Downloads through `FileSavePlugin.kt`, which only a device
// runs, and an export that held the files in memory closed the app there.
//
// Run by `.github/workflows/android-launch-smoke.yml` after the folder import,
// whose notes and files it exports. Needs one booted, unlocked device or
// emulator on adb.
//
// Usage: node scripts/android-e2e-export.mjs

import {
  ACTIVITY,
  adb,
  fail,
  labelled,
  openSettings,
  pidOf,
  PKG,
  scrollTo,
  sleep,
  tap,
  waitFor,
} from './android-device.mjs'
import { english } from './android-ui-labels.mjs'

const ADD_BLOCK = english('action.addBlock')
const EXPORT = english('data.exportButton')
const DOWNLOADS = '/sdcard/Download'
const EXPORT_TIMEOUT_MS = 240_000

/** The exports in Downloads; one still being written has another name. */
const exported = () =>
  adb(['shell', 'ls', DOWNLOADS], { allowFail: true })
    .split(/\r?\n/)
    .filter((name) => /^agaric-export-.*\.zip$/.test(name))

async function main() {
  adb(['wait-for-device'])
  adb(['shell', `rm -f ${DOWNLOADS}/agaric-export-*`])
  adb(['shell', 'am', 'force-stop', PKG])
  adb(['shell', 'am', 'start', '-W', '-n', ACTIVITY, '-a', `${PKG}.action.today`])
  await waitFor(`the journal never showed '${ADD_BLOCK}'`, labelled(ADD_BLOCK))
  await openSettings(english('settings.tabData'))
  const pid = pidOf()
  tap(await scrollTo(`Settings never showed '${EXPORT}'`, labelled(EXPORT)))

  const deadline = Date.now() + EXPORT_TIMEOUT_MS
  while (exported().length === 0) {
    if (pidOf() !== pid) fail(`the app closed after '${EXPORT}'`)
    if (Date.now() > deadline) fail(`no ZIP in Downloads ${EXPORT_TIMEOUT_MS / 1000}s after it`)
    await sleep(1000)
  }
  if (pidOf() !== pid) fail(`the app closed after '${EXPORT}'`)
  const [name] = /** @type {[string]} */ (exported())

  // On the phone: a large file pulled over adb can drop the emulator's connection.
  adb(['shell', 'unzip', '-tq', `${DOWNLOADS}/${name}`])
  const entries = adb(['shell', 'zipinfo', '-1', `${DOWNLOADS}/${name}`]).split(/\r?\n/)
  const files = entries.filter((entry) => /^assets\/[^/]+\/[^/]+$/.test(entry))
  if (files.length === 0) fail(`${name} holds no file of the space`, entries.join('\n'))
  adb(['shell', `rm -f ${DOWNLOADS}/agaric-export-*`])
  console.log(`OK: '${EXPORT}' saves a whole ZIP to Downloads, with ${files.length} files`)
}

await main()
