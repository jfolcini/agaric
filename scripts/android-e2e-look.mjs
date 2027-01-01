#!/usr/bin/env node
// Android on-device check that a cold start is in the look that was picked
// (#8268): the web view has a ground of its own until its page paints, and it
// was Spore print's under every look.
//
// It picks Foxfire, and starts the app closed in light and in dark, each the
// first start in that mode, watching the screen. Android draws its start screen,
// with the icon, before the app runs and always in Spore print's colour; the
// empty screen after it must have Foxfire's.
//
// It leaves the device in light mode and the app in Spore print. Needs one
// booted, unlocked device or emulator on adb, in light mode. Run by
// `.github/workflows/android-launch-smoke.yml`.
//
// Usage: node scripts/android-e2e-look.mjs

import {
  ACTIVITY,
  adb,
  fail,
  KEYCODE_HOME,
  PKG,
  pidOf,
  screenshot,
  sleep,
  tap,
  waitFor,
} from './android-device.mjs'
import { english } from './android-ui-labels.mjs'

const MENU = english('sidebar.openMenu')
const SETTINGS = english('sidebar.settings')
const SECTIONS = english('settings.backToSections')
const APPEARANCE = english('settings.tabAppearance')
/** Chromium writes what the page stored a few seconds later. */
const STORED_MS = 6000
const START_MS = 10_000
/** Android's start screen stands without its icon for a frame as it leaves. */
const SEEN_FRAMES = 2
const GRID = Array.from({ length: 21 }, (_, i) => 0.15 + (i * 0.7) / 20)

const labelled = (label) => (nodes) => nodes.find((n) => n.label === label)

/** The colour most of the screen has between the system's bars, and whether all of it has. */
function ground() {
  const { width, height, at } = screenshot()
  const counts = new Map()
  for (const y of GRID) {
    for (const x of GRID) {
      const colour = at(Math.round(x * width), Math.round(y * height)).join()
      counts.set(colour, (counts.get(colour) ?? 0) + 1)
    }
  }
  const colour = [...counts.keys()].toSorted((a, b) => counts.get(b) - counts.get(a))[0] ?? ''
  return { colour, empty: counts.size === 1 }
}

const near = (a, b) => {
  const other = b.split(',')
  return a.split(',').every((channel, i) => Math.abs(channel - other[i]) <= 2)
}

async function pickLook(name) {
  tap(await waitFor('no menu button', labelled(MENU)))
  tap(await waitFor(`the menu never showed '${SETTINGS}'`, labelled(SETTINGS)))
  tap(await waitFor(`Settings never showed '${APPEARANCE}'`, labelled(APPEARANCE)))
  const { width, height } = screenshot()
  const swipe = [width / 2, height * 0.7, width / 2, height * 0.4, 500]
  tap(
    await waitFor(`no look '${name}'`, (nodes) => {
      const card = nodes.find((n) => n.label.includes(name))
      if (card && card.y < height * 0.8) return card
      adb(['shell', 'input', 'swipe', ...swipe.map((n) => String(Math.round(n)))])
    }),
  )
  await sleep(STORED_MS)
}

/** On today: the app opens where it was left, and Settings has no menu button. */
const launch = () => adb(['shell', 'am', 'start', '-n', ACTIVITY, '-a', `${PKG}.action.today`])

async function start() {
  launch()
  await waitFor(`the app never showed '${MENU}'`, labelled(MENU))
}

async function stop() {
  adb(['shell', 'input', 'keyevent', KEYCODE_HOME])
  await sleep(1000)
  adb(['shell', 'am', 'force-stop', PKG])
  for (let t = 0; t < 10 && pidOf(); t++) await sleep(500)
  if (pidOf()) fail(`${PKG} was still running after am force-stop`)
}

/** Every empty screen of a cold start, in order, and the ground the app settles on. */
async function watchStart() {
  launch()
  const empty = []
  const deadline = Date.now() + START_MS
  while (Date.now() < deadline) {
    const seen = ground()
    if (seen.empty) empty.push(seen.colour)
  }
  await waitFor(`the app never showed '${MENU}'`, labelled(MENU))
  return { empty, settled: ground().colour }
}

async function main() {
  adb(['wait-for-device'])
  await stop()
  await start()
  await pickLook(english('settings.lookFoxfire'))

  for (const [mode, night] of [
    ['light', 'no'],
    ['dark', 'yes'],
  ]) {
    await stop()
    adb(['shell', 'cmd', 'uimode', 'night', night])
    const { empty, settled } = await watchStart()
    console.log(`${mode}: empty screens ${empty.join(' | ')}; settled on ${settled}`)
    const wrong = empty.filter((colour) => !near(colour, settled))
    if (wrong.length >= SEEN_FRAMES) {
      fail(`Foxfire started in another look's ${wrong[0]} in ${mode}, not in ${settled}`)
    }
    if (wrong.length === empty.length) fail(`no empty screen was seen in ${mode}`)
    console.log(`OK: Foxfire starts on its own ground in ${mode}`)
  }

  adb(['shell', 'cmd', 'uimode', 'night', 'no'])
  await pickLook(english('settings.lookSpore'))
  // Settings opens where it was left, and the next check looks for its list.
  tap(await waitFor(`no '${SECTIONS}'`, labelled(SECTIONS)))
  await sleep(STORED_MS)
}

await main()
