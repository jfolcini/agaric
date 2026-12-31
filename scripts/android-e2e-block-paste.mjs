#!/usr/bin/env node
// Android on-device check: *Copy*, then *Paste*, in the block menu puts back a
// block with what is under it and its formatting, and with the app restarted in
// between, when its own copy reads as another app's, the text.
//
// Android's clipboard plugin refuses a clip that has HTML, which a copy of
// blocks and one made in a browser have, and the web view may not read the
// clipboard, so only a device shows whether `AgaricShareBridge.readClipboard`
// does. The menu opens on a hold.
//
// Run by `.github/workflows/android-launch-smoke.yml` after the launch smoke,
// which installs the APK. Needs one booted, unlocked device or emulator on adb.
//
// Usage: node scripts/android-e2e-block-paste.mjs

import {
  ACTIVITY,
  adb,
  hold,
  KEYCODE_ENTER,
  KEYCODE_ESCAPE,
  KEYCODE_TAB,
  PKG,
  sleep,
  tap,
  waitFor,
} from './android-device.mjs'
import { english } from './android-ui-labels.mjs'

const ADD_BLOCK = english('action.addBlock')
const COPY = english('pageHeader.copy')
const PASTE = english('pageHeader.paste')
/** The save on leaving the editor, and a menu's or a toast's way out, show nothing to wait for. */
const SETTLE_MS = 3000

const type = (text) => adb(['shell', 'input', 'text', `'${text}'`])
const press = (keycode) => adb(['shell', 'input', 'keyevent', keycode])

/** The menu's row `name`, which names its key too once a keyboard has been used. */
const row = (name) => (nodes) =>
  nodes.find((n) => n.label === name || n.label.startsWith(`${name} Ctrl`))

async function main() {
  const stamp = Date.now()
  const lead = `lead${stamp}`
  const link = `link${stamp}`
  const under = `under${stamp}`

  const start = () => {
    adb(['shell', 'am', 'force-stop', PKG])
    adb(['shell', 'am', 'start', '-W', '-n', ACTIVITY])
  }
  const choose = async (name) => {
    hold(
      await waitFor(`'${lead}' was not on screen`, (nodes) =>
        nodes.find((n) => n.label.includes(lead)),
      ),
    )
    tap(await waitFor(`holding a block opened no menu with '${name}'`, row(name)))
    await sleep(SETTLE_MS)
  }
  /** How often the link shows, and how far in each block under it starts. */
  const shown = (nodes) => ({
    links: nodes.filter((n) => n.label === link).length,
    lefts: nodes.filter((n) => n.label === under).map((n) => n.left),
  })

  adb(['wait-for-device'])
  start()
  await waitFor(`the journal never showed '${ADD_BLOCK}'`, (nodes) =>
    nodes.find((n) => n.label === ADD_BLOCK),
  )
  press(KEYCODE_ESCAPE)
  tap(
    await waitFor(`'${ADD_BLOCK}' did not come back after leaving the editor`, (nodes) =>
      nodes.find((n) => n.label === ADD_BLOCK),
    ),
  )
  type(`${lead}[${link}](https://example.com)`)
  press(KEYCODE_ENTER)
  type(under)
  press(KEYCODE_TAB)
  press(KEYCODE_ESCAPE)
  await sleep(SETTLE_MS)
  let before = shown([])
  await waitFor('the two blocks typed did not show', (nodes) => {
    before = shown(nodes)
    return before.links > 0 && before.lefts.length > 0 ? nodes[0] : undefined
  })

  await choose(COPY)
  await choose(PASTE)
  // Read as plain text the link would be a part of its line, and no node of its own.
  await waitFor(`'${PASTE}' did not put back the link and the block under it`, (nodes) => {
    const { links, lefts } = shown(nodes)
    const twice = links === 2 * before.links && lefts.length === 2 * before.lefts.length
    return twice && lefts.every((left) => before.lefts.includes(left)) ? nodes[0] : undefined
  })
  console.log(`OK: '${COPY}', then '${PASTE}' in the block menu keeps nesting and formatting`)

  start()
  await choose(PASTE)
  await waitFor(`'${PASTE}' did not read the HTML another run of the app copied`, (nodes) =>
    nodes.find((n) => n.label.includes(lead + link)),
  )
  console.log(`OK: '${PASTE}' reads a copy with HTML that is not this run's own`)
}

await main()
