#!/usr/bin/env node
// Android on-device check: *Import folder* (Settings › Data) opens the system's
// folder picker, and the notes of the folder picked there keep its subfolders
// in their titles and bring the files they embed. The files of one note are
// more together than one Java string on the app's heap, with an accent in the
// note, which makes that string twice as long: they all come, and the one over
// the limit is named (#8331).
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
  button,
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
const IMPORTED = english('data.importResultPages_other').replace('{{count}}', '3')
const WARNED_ONCE = english('data.importWarningsHeading_one').replace('{{count}}', '1')
const VIEW = english('data.importViewAction')
const FILES_APP = 'com.android.documentsui'
const PIXEL =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

async function main() {
  const stamp = Date.now()
  // The first folder of the phone's storage, before *Alarms*.
  const folder = `agaricfolder${stamp}`
  const below = `below${stamp}`
  const shell = (command) => adb(['shell', command])

  adb(['wait-for-device'])
  shell(`mkdir -p /sdcard/${folder}/${below}`)
  shell(`echo '- a note with ![[pixel.png]]' > /sdcard/${folder}/top${stamp}.md`)
  shell(
    `echo '- Café in Málaga ![[atlas.pdf]] ![[map.pdf]] ![[guide.pdf]]' > /sdcard/${folder}/large${stamp}.md`,
  )
  for (const [name, megabytes] of [
    ['atlas', 94],
    ['map', 45],
    ['guide', 40],
  ]) {
    shell(`truncate -s ${megabytes}M /sdcard/${folder}/${name}.pdf`)
  }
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

  await scrollTo(`the import did not say '${IMPORTED}'`, (nodes) =>
    nodes.find((n) => n.label.startsWith(IMPORTED)),
  )
  await scrollTo(`the import did not say '${WARNED_ONCE}'`, labelled(WARNED_ONCE))
  await scrollTo('the import did not name the file it left out', (nodes) =>
    nodes.find((n) => n.label.includes("attachment 'atlas.pdf' was left out")),
  )
  tap(await scrollTo(`the import offered no '${VIEW}'`, labelled(VIEW)))
  await waitFor(`no page is named after the subfolder '${below}'`, (nodes) =>
    nodes.find((n) => n.label.includes(below)),
  )
  shell(`rm -r /sdcard/${folder}`)
  console.log(
    `OK: '${IMPORT_FOLDER}' imports the folder picked, with its subfolder and attachments, large ones too`,
  )
}

await main()
