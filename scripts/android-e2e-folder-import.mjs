#!/usr/bin/env node
// Android on-device check: *Import folder* (Settings › Data) opens the system's
// folder picker, and the notes of the folder picked there keep its subfolders
// in their titles and bring the file one of them embeds.
//
// A web page's own folder input offers only files on Android, whose folder is
// lost, so the app asks for the folder through `FolderImportPlugin.kt`, which
// only a device runs.
//
// Run by `.github/workflows/android-launch-smoke.yml` after the launch smoke,
// which installs the APK. Needs one booted, unlocked device or emulator on adb,
// with Android's own Files app.
//
// Usage: node scripts/android-e2e-folder-import.mjs

import {
  ACTIVITY,
  adb,
  labelled,
  openSettings,
  PKG,
  scrollTo,
  tap,
  waitFor,
} from './android-device.mjs'
import { english } from './android-ui-labels.mjs'

const ADD_BLOCK = english('action.addBlock')
const IMPORT_FOLDER = english('data.importFolderButton')
const IMPORTED = english('data.importResultPages_other').replace('{{count}}', '2')
const WARNED = english('data.importWarningsHeading_one').replace('{{count}}', '1')
const VIEW = english('data.importViewAction')
const FILES_APP = 'com.android.documentsui'
const PIXEL =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

/** The Files app's buttons are written in capitals on some versions. */
const button = (name) => (nodes) => nodes.find((n) => n.label.toLowerCase() === name)

async function main() {
  const stamp = Date.now()
  // The first folder of the phone's storage, before *Alarms*.
  const folder = `agaricfolder${stamp}`
  const below = `below${stamp}`
  const shell = (command) => adb(['shell', command])

  adb(['wait-for-device'])
  shell(`mkdir -p /sdcard/${folder}/${below}`)
  shell(`echo '- a note with ![[pixel.png]]' > /sdcard/${folder}/top${stamp}.md`)
  shell(`echo '- a note further down' > /sdcard/${folder}/${below}/note${stamp}.md`)
  shell(`echo '${PIXEL}' | base64 -d > /sdcard/${folder}/pixel.png`)

  adb(['shell', 'am', 'force-stop', PKG])
  adb(['shell', 'am', 'start', '-W', '-n', ACTIVITY, '-a', `${PKG}.action.today`])
  await waitFor(`the journal never showed '${ADD_BLOCK}'`, labelled(ADD_BLOCK))
  await openSettings(english('settings.tabData'))
  tap(await scrollTo(`Settings never showed '${IMPORT_FOLDER}'`, labelled(IMPORT_FOLDER)))

  tap(await waitFor(`the picker never listed '${folder}'`, labelled(folder), FILES_APP))
  await waitFor(`the picker did not open '${folder}'`, labelled(below), FILES_APP)
  tap(await waitFor('the picker takes no folder', button('use this folder'), FILES_APP))
  tap(await waitFor('the picker did not ask to allow it', button('allow'), FILES_APP))

  await scrollTo(`the import did not say '${IMPORTED}' without a warning`, (nodes) =>
    nodes.some((n) => n.label.includes(WARNED))
      ? undefined
      : nodes.find((n) => n.label.startsWith(IMPORTED)),
  )
  tap(await scrollTo(`the import offered no '${VIEW}'`, labelled(VIEW)))
  await waitFor(`no page is named after the subfolder '${below}'`, (nodes) =>
    nodes.find((n) => n.label.includes(below)),
  )
  shell(`rm -r /sdcard/${folder}`)
  console.log(`OK: '${IMPORT_FOLDER}' imports the folder picked, with its subfolder and attachment`)
}

await main()
