#!/usr/bin/env node
// Android on-device check: an entry picked from an editor list while the
// keyboard is composing the typed word takes that word with it, and what is
// typed next goes in once (#8304); behind a link, a letter and Backspace are
// the line's, not the link's.
//
// The keyboard keeps the word in a copy of its own and writes it again when the
// two disagree, so only its own keys show it: `input text` composes nothing.
//
// Run by `.github/workflows/android-launch-smoke.yml` after the launch smoke,
// which installs the APK. Needs one booted, unlocked device or emulator on adb
// with Android's own keyboard.
//
// Usage: node scripts/android-e2e-pick-while-composing.mjs

import {
  ACTIVITY,
  adb,
  KEYBOARD,
  KEYCODE_ESCAPE,
  labelled,
  PKG,
  scrollTo,
  sleep,
  tap,
  waitFor,
} from './android-device.mjs'
import { english } from './android-ui-labels.mjs'

const ADD_BLOCK = english('action.addBlock')
/** The keyboard writes its word again a moment after the pick, with nothing on screen to wait for. */
const SETTLE_MS = 1500

/** Presses the keyboard's own keys. */
async function press(...names) {
  const keys = await waitFor(
    `the keyboard does not show the keys ${names.join(' ')}`,
    (nodes) => {
      const found = names.map((name) => nodes.find((n) => n.label.toLowerCase() === name))
      return found.every(Boolean) ? found : undefined
    },
    KEYBOARD,
  )
  for (const key of keys) tap(key)
  await sleep(SETTLE_MS)
}

/** Writes a new line: `start`, a word on the keyboard, the entry for it, then `keys`. */
async function write(start, word, entry, keys) {
  tap(await scrollTo(`the journal never showed '${ADD_BLOCK}'`, labelled(ADD_BLOCK)))
  await sleep(SETTLE_MS)
  adb(['shell', 'input', 'text', `'${start}'`])
  await press(...word)
  tap(await waitFor(`'${start}${word}' offered no entry`, (nodes) => nodes.find(entry)))
  await sleep(SETTLE_MS)
  await press(...keys)
  adb(['shell', 'input', 'keyevent', KEYCODE_ESCAPE])
}

async function main() {
  adb(['wait-for-device'])
  // The emulator has a hardware keyboard, beside which Android shows none of its own.
  adb(['shell', 'settings', 'put', 'secure', 'show_ime_with_hard_keyboard', '1'])
  adb(['shell', 'am', 'force-stop', PKG])
  adb(['shell', 'am', 'start', '-W', '-n', ACTIVITY])
  await waitFor(`the journal never showed '${ADD_BLOCK}'`, labelled(ADD_BLOCK))
  adb(['shell', 'input', 'keyevent', KEYCODE_ESCAPE])

  await write('go :', 'smi', (n) => n.label.includes(':smiling_face_with_3_hearts'), ['o', 'k'])
  await waitFor("an emoji picked for ':smi' did not read 'go 🥰ok'", labelled('go 🥰ok'))
  console.log('OK: a picked emoji takes the word being composed, and typing goes on behind it')

  const page = (n) => n.label.includes('pict') && !n.label.includes('[[')
  await write('go [[', 'pict', page, ['o', 'k'])
  await waitFor("'ok' typed behind a picked link did not read 'ok'", labelled('ok'))
  console.log('OK: a picked link takes the word being composed, and typing goes on behind it')

  await write('up [[', 'pict', page, ['delete', 'o', 'k'])
  await waitFor('Backspace behind a link did not delete the link', labelled('up ok'))
  console.log("OK: the keyboard's Backspace behind a link deletes the link")
}

await main()
