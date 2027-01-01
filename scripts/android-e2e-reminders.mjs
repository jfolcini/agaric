#!/usr/bin/env node
// Android on-device check of the reminders while Agaric is not on screen
// (#7613): AlarmManager announces them, set by `useAndroidReminders` each time
// the app leaves the screen or the recent apps lie over it.
//
// It dates a task tomorrow and fails unless leaving the app sets one alarm for
// it, the alarm is there again after a restart of the phone, finishing the task
// takes it away, swiping the app away from the recent apps sets it too (#8318),
// and, with the app closed and the clock moved past the reminder time, the task
// is announced, once, with Agaric's own icon, and not again when the app is
// opened. Turning the reminders on has to ask for the permission.
//
// It moves the device's clock a day ahead and leaves it there, so it runs last.
// Needs one booted emulator whose image allows `adb root`, without a lock, on
// adb. Run by `.github/workflows/android-launch-smoke.yml`.
//
// Usage: node scripts/android-e2e-reminders.mjs

import {
  ACTIVITY,
  adb,
  appOnTop,
  button,
  fail,
  KEYCODE_ESCAPE,
  KEYCODE_HOME,
  labelled,
  openSettings,
  PKG,
  pidOf,
  sleep,
  tap,
  waitFor,
} from './android-device.mjs'
import { english } from './android-ui-labels.mjs'

const ADD_BLOCK = english('action.addBlock')
const CAPTURE = english('quickCapture.saveButton')
const CAPTURED = english('quickCapture.successToast')
const REMIND_ME = english('notifications.enableLabel')
/** Mirrors `DEFAULT_TIME` in `src-tauri/src/reminders.rs`. */
const DEFAULT_TIME = '09:00'
const DUE = english('block.dueDate').split('{{')[0]
const TOMORROW = english('dateChip.tomorrow')
const TODO = english('block.taskState.todo')
const DONE = english('block.taskState.done')
const KEYCODE_MOVE_END = '123'
const KEYCODE_APP_SWITCH = '187'
const ALARM_TIMEOUT_MS = 20_000
const BOOT_TIMEOUT_MS = 240_000
/** Longer than the backend's minute tick, which would announce the task again. */
const PAST_A_TICK_MS = 75_000

const TASK = `agaricreminder${Date.now()}`

// The checkbox is named with its task's text, then its state.
const isBox = (n, state) => n.label.startsWith(TASK) && n.label.endsWith(state)
const box = (state) => (nodes) => nodes.find((n) => isBox(n, state))
const onTask = (nodes) => nodes.find((n) => n.label.includes(TASK) && !isBox(n, TODO))
const starting = (start) => (nodes) => nodes.find((n) => n.label.startsWith(start))
const key = (code) => adb(['shell', 'input', 'keyevent', code])
const type = (text) => adb(['shell', 'input', 'text', `'${text.replaceAll(' ', '%s')}'`])
const open = (action) =>
  adb(['shell', 'am', 'start', '-W', '-n', ACTIVITY, '-a', `${PKG}.action.${action}`])

/**
 * The reminders AlarmManager holds: every alarm of the notification plugin's
 * publisher. The dump names some alarms again, with their type before the tag.
 */
function alarms() {
  const dump = adb(['shell', 'dumpsys', 'alarm'])
  const pending = dump.slice(0, dump.search(/^\s*Top Alarms:/m))
  return [...pending.matchAll(/^\s*tag=\*walarm\*:\S*TimedNotificationPublisher/gm)].length
}

async function expectAlarms(count, when, timeout = ALARM_TIMEOUT_MS) {
  const deadline = Date.now() + timeout
  let held = alarms()
  while (held !== count && Date.now() < deadline) {
    await sleep(1000)
    held = alarms()
  }
  if (held !== count) {
    const dump = adb(['shell', 'dumpsys', 'alarm']).split('\n')
    const own = dump.filter((line) => line.includes(PKG))
    fail(`${held} reminders were set ${when}, not ${count}`, own.slice(0, 40).join('\n'))
  }
  console.log(`OK: ${count} reminders set ${when}`)
}

async function leave() {
  key(KEYCODE_HOME)
  for (let t = 0; t < 10 && appOnTop(); t++) await sleep(500)
  if (appOnTop()) fail('the app was still on screen after Home')
}

/** Ends the app from the recent apps, where it is the one in the middle. */
async function swipeAway() {
  const [, width, height] = /** @type {[string, string, string]} */ (
    adb(['shell', 'wm', 'size']).match(/(\d+)x(\d+)/)
  )
  const [x, from, to] = [+width / 2, +height / 2, +height / 20].map((n) => String(Math.round(n)))
  key(KEYCODE_APP_SWITCH)
  // The app stays resumed under them; only the focus goes.
  const focused = () => adb(['shell', 'dumpsys', 'window']).match(/mCurrentFocus=.*/)?.[0]
  for (let t = 0; t < 10 && focused()?.includes(PKG); t++) await sleep(500)
  if (focused()?.includes(PKG)) fail('the recent apps did not open')
  // As long as a quick hand takes to swipe.
  await sleep(1000)
  adb(['shell', 'input', 'swipe', x, from, x, to, '200'])
  for (let t = 0; t < 10 && pidOf(); t++) await sleep(1000)
  if (pidOf())
    fail('a swipe in the recent apps left the app running, so a closed app was not checked')
}

/** The notifications on the device that carry the task's title. */
const announcements = () =>
  adb(['shell', 'dumpsys', 'notification', '--noredact'])
    .split('NotificationRecord(')
    .filter((record) => record.includes(`pkg=${PKG} `) && record.includes(TASK))
const announced = () => announcements().length
/** A drawable of the app's own; Android's start with 0x01. */
const OWN_ICON = /icon=Icon\(typ=RESOURCE pkg=\S+ id=0x7f/

async function restartPhone() {
  adb(['reboot'])
  const deadline = Date.now() + BOOT_TIMEOUT_MS
  await sleep(5000)
  adb(['wait-for-device'])
  const booted = () =>
    adb(['shell', 'getprop', 'sys.boot_completed'], { allowFail: true }).trim() === '1'
  while (!booted()) {
    if (Date.now() > deadline) fail('the phone did not come back after adb reboot')
    await sleep(2000)
  }
  adb(['shell', 'wm', 'dismiss-keyguard'])
}

async function main() {
  adb(['wait-for-device'])
  // From an empty app: the blocks of earlier scripts push what this one waits for off the screen.
  adb(['shell', 'pm', 'clear', PKG])
  adb(['shell', 'pm', 'revoke', PKG, 'android.permission.POST_NOTIFICATIONS'])

  open('today')
  await waitFor(`the journal never showed '${ADD_BLOCK}'`, labelled(ADD_BLOCK))
  await openSettings(english('settings.tabNotifications'))
  tap(await waitFor(`no switch '${REMIND_ME}'`, labelled(REMIND_ME)))
  tap(
    await waitFor(
      `'${REMIND_ME}' did not ask for the permission`,
      button('allow'),
      'com.android.permissioncontroller',
    ),
  )
  // Android 16's dump does not tell a switch that is on; the time is off limits until this one is.
  await waitFor(`'${REMIND_ME}' did not turn on`, (nodes) =>
    nodes.find((n) => n.label === DEFAULT_TIME && n.enabled),
  )

  open('capture')
  await waitFor('Quick capture did not open with the cursor in its field', (nodes) =>
    labelled(CAPTURE)(nodes) ? nodes.find((n) => n.typing) : undefined,
  )
  type(`[ ] ${TASK}`)
  await waitFor('Quick capture did not hold the task alone', labelled(`[ ] ${TASK}`))
  tap(await waitFor('no capture button', labelled(CAPTURE)))
  open('today')
  await waitFor(`'${TASK}' never reached the journal`, (nodes) =>
    labelled(ADD_BLOCK)(nodes) && box(TODO)(nodes) ? onTask(nodes) : undefined,
  )
  // On a screen this small the capture's message can lie over the task, and a tap on it can hit
  // its Undo.
  await waitFor("the capture's message did not go away", (nodes) =>
    labelled(CAPTURED)(nodes) ? undefined : onTask(nodes),
  )
  // A tap can land while the keyboard moves the page, so it repeats until the
  // cursor is in the task.
  await waitFor('the task did not open for editing', (nodes) => {
    const task = onTask(nodes)
    const field = nodes.find((n) => n.typing)
    if (task && field && field.top <= task.y && task.y <= field.bottom) return field
    if (task) tap(task)
  })
  key(KEYCODE_MOVE_END)
  type(' /due')
  tap(await waitFor('the slash menu never offered DUE', starting('DUE')))
  tap(await waitFor(`the date sheet never offered '${TOMORROW}'`, labelled(TOMORROW)))
  // The date's name starts with the word on it, as in `Tomorrow, Due …`.
  await waitFor('the task got no due date', (nodes) =>
    nodes.find((n) => n.label.startsWith(TOMORROW) && n.label.includes(DUE)),
  )
  key(KEYCODE_ESCAPE)

  await leave()
  await expectAlarms(1, 'after leaving the app')
  await restartPhone()
  await expectAlarms(1, 'after a restart of the phone', BOOT_TIMEOUT_MS)

  open('today')
  tap(await waitFor('the task had no checkbox', box(TODO)))
  await waitFor('the task was not finished', box(DONE))
  await leave()
  await expectAlarms(0, 'with the task finished')

  open('today')
  tap(await waitFor('the finished task had no checkbox', box(DONE)))
  await waitFor('the task was not opened again', box(TODO))
  await swipeAway()
  await expectAlarms(1, 'with the task open again and the app swiped away')
  if (announced() !== 0) fail('the task was announced before its date')
  adb(['root'])
  // `adb root` answers before the connection drops.
  await sleep(2000)
  adb(['wait-for-device'])
  adb(['shell', 'settings', 'put', 'global', 'auto_time', '0'])
  // Tomorrow at 11:00, past the default reminder time and the hour Android may add.
  const [today, offset] = adb(['shell', 'date', '+%Y-%m-%d_%z']).trim().split('_')
  const eleven = Date.parse(`${today}T11:00:00${offset}`) / 1000 + 24 * 3600
  adb(['shell', 'date', `@${eleven}`])
  for (let t = 0; t < 30 && announced() === 0; t++) await sleep(2000)
  if (announced() !== 1) {
    fail(
      `the task was announced ${announced()} times with the app closed`,
      adb(['shell', 'dumpsys', 'alarm'])
        .split('\n')
        .filter((line) => line.includes(PKG))
        .slice(0, 40)
        .join('\n'),
    )
  }
  const [record = ''] = announcements()
  if (!OWN_ICON.test(record)) {
    fail("the announcement did not carry Agaric's icon", record.match(/icon=.*/)?.[0])
  }
  console.log("OK: the task was announced on its date with the app closed, with Agaric's icon")

  open('today')
  await waitFor(`the journal never showed '${ADD_BLOCK}'`, labelled(ADD_BLOCK))
  await sleep(PAST_A_TICK_MS)
  if (announced() !== 1) fail(`opening the app made it ${announced()} announcements, not 1`)
  console.log('OK: opening the app did not announce it again')
}

await main()
