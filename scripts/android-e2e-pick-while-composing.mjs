#!/usr/bin/env node
// Android on-device check: an entry picked from an editor list while the
// keyboard is composing the typed word takes that word with it, and what is
// typed next goes in once (#8304); behind a link, a letter and Backspace are
// the line's, not the link's, and the keyboard stays open (#8315); a letter in
// front of a heading's or a bold word goes in (#8332); and the keyboard stays
// open as Enter leaves a list (#8345).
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
  KEYCODE_MOVE_HOME,
  labelled,
  PKG,
  scrollTo,
  sleep,
  tap,
  waitFor,
} from './android-device.mjs'
import { english } from './android-ui-labels.mjs'

const ADD_BLOCK = english('action.addBlock')
const DELETE = '\b'
const ENTER = '\n'
/** The keyboard's keys, and how many of them each row is moved in by. */
const ROWS = [
  { keys: 'qwertyuiop', indent: 0 },
  { keys: 'asdfghjkl', indent: 0.5 },
  { keys: `zxcvbnm${DELETE}`, indent: 1.5 },
  // Three keys' widths of space bar and full stop are between the two.
  { keys: ` ...${ENTER}`, indent: 4.5 },
]
/**
 * The keyboard writes its word again a moment after the pick, and reads text it did not type a
 * moment late, with nothing on screen to wait for.
 */
const SETTLE_MS = 1500

/** Where `key` is on the keyboard, whose keys have a node of their own only at times. */
function place(key, { left, top, bottom, x }) {
  const row = ROWS.findIndex(({ keys }) => keys.includes(key))
  const { keys, indent } = /** @type {{ keys: string, indent: number }} */ (ROWS[row])
  const [width, height] = [(2 * (x - left)) / 10, (bottom - top) / 4]
  return {
    x: Math.round(left + (keys.indexOf(key) + indent + 0.5) * width),
    y: Math.round(top + (row + 0.5) * height),
  }
}

/** Read once: a later dump can leave the letters out. */
let keyboard
/** Presses the keyboard's own keys. */
async function press(keys) {
  keyboard ??= await waitFor(
    'the keyboard did not show',
    // Two have that id: the one with the suggestions, and in it the one with the keys.
    (nodes) => nodes.filter((n) => n.id === `${KEYBOARD}:id/keyboard_view`)[1],
    KEYBOARD,
  )
  for (const key of keys) tap(place(key, keyboard))
  await sleep(SETTLE_MS)
}

/** Writes a new line: `start`, a word on the keyboard, the entry for it, then `after`. */
async function write(start, word, entry, after) {
  tap(await scrollTo(`the journal never showed '${ADD_BLOCK}'`, labelled(ADD_BLOCK)))
  await sleep(SETTLE_MS)
  adb(['shell', 'input', 'text', `'${start}'`])
  await sleep(SETTLE_MS)
  await press(word)
  tap(await waitFor(`'${start}${word}' offered no entry`, (nodes) => nodes.find(entry)))
  await sleep(SETTLE_MS)
  await press(after)
  adb(['shell', 'input', 'keyevent', KEYCODE_ESCAPE])
}

/** Writes a new line, opens it again and types `before` in front of it, behind its marker. */
async function writeInFront(line, word, before) {
  tap(await scrollTo(`the journal never showed '${ADD_BLOCK}'`, labelled(ADD_BLOCK)))
  await sleep(SETTLE_MS)
  adb(['shell', 'input', 'text', `'${line}'`])
  await sleep(SETTLE_MS)
  adb(['shell', 'input', 'keyevent', KEYCODE_ESCAPE])
  await sleep(SETTLE_MS)
  tap(await scrollTo(`'${line}' was not shown`, labelled(word)))
  await sleep(SETTLE_MS)
  adb(['shell', 'input', 'keyevent', KEYCODE_MOVE_HOME])
  await sleep(SETTLE_MS)
  await press(before)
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

  await write('go :', 'smi', (n) => n.label.includes(':smiling_face_with_3_hearts'), 'ok')
  await waitFor("an emoji picked for ':smi' did not read 'go 🥰ok'", labelled('go 🥰ok'))
  console.log('OK: a picked emoji takes the word being composed, and typing goes on behind it')

  const page = (word) => (n) => n.label.includes(word) && !n.label.includes('[[')
  await write('go [[', 'pict', page('pict'), 'ok')
  await waitFor("'ok' typed behind a picked link did not read 'ok'", labelled('ok'))
  console.log('OK: a picked link takes the word being composed, and typing goes on behind it')

  // A word of its own: the line above shows the first link.
  await write('up [[', 'rose', page('rose'), `${DELETE}ok`)
  await waitFor('Backspace behind a link did not delete the link', labelled('up ok'))
  console.log("OK: the keyboard's Backspace behind a link deletes the link")

  await write('at [[', 'moss', page('moss'), ` ${DELETE}by`)
  await waitFor(
    "'by' typed after Backspace on a space behind a link did not read 'by'",
    labelled('by'),
  )
  console.log('OK: Backspace on a space behind a link keeps the keyboard open')

  for (const { word, line } of [
    { word: 'fern', line: '# fern' },
    { word: 'reed', line: '**reed**' },
  ]) {
    await writeInFront(line, word, 'by')
    // The keyboard starts a line with a capital.
    const written = (n) => n.label.toLowerCase() === `by${word}`
    await waitFor(`'by' did not go in front of '${line}'`, (nodes) => nodes.find(written))
    console.log(`OK: a letter goes in front of '${line}'`)
  }

  tap(await scrollTo(`the journal never showed '${ADD_BLOCK}'`, labelled(ADD_BLOCK)))
  await sleep(SETTLE_MS)
  adb(['shell', 'input', 'text', "'- mint'"])
  await sleep(SETTLE_MS)
  await press(ENTER)
  await press(ENTER)
  await press('so')
  adb(['shell', 'input', 'keyevent', KEYCODE_ESCAPE])
  await waitFor("'so' typed after Enter left a list did not read 'so'", (nodes) =>
    nodes.find((n) => n.label.toLowerCase() === 'so'),
  )
  console.log('OK: the keyboard stays open as Enter leaves a list')
}

await main()
