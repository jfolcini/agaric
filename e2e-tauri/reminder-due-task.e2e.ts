// ---------------------------------------------------------------------------
// Real-backend OS reminder for a due task.
//
// The reminder is the maintenance job `reminders_tick` (`reminders.rs`): on a
// run at or after the chosen local time it notifies every open task due on the
// run's local date that has no row in its fired ledger, writing the row first.
// The mock has no job, no ledger and no OS, so only this lane shows a reminder
// that never fires.
//
// The sink is the session bus: `dbus-monitor` sees the app's
// `org.freedesktop.Notifications.Notify` call (notify-rust, `notifier.rs`)
// whether or not a notification daemon answers it, and the summary is the
// task's first line.
//
// No wall-clock window: the reminder minute is the current one, so the next
// run is already past it, and the task is due on that minute's date. Near
// midnight the minute is the coming midnight instead, so the run that fires
// sees the same date the task is due on.
//
// The job runs on the maintenance daemon's tick, a few seconds under the e2e
// sandbox (`maintenance::tick_interval`), and that real run is what the spec
// proves. It waits for one run only; that a later run does not notify again is the
// ledger's job, pinned by `fires_exactly_once_across_two_ticks`.
//
// The reminder speaks the UI language: the app stores its words
// (`useReminderText`) and the job reads them as it fires, so a task due after a
// switch to Español is reminded "Vence hoy". The task is written before the
// switch, while the labels the helpers click are English, and dated after it.
//
// The same daemon writes today's snapshot beside the database a little after
// boot, and Settings › Data says when: the file on disk, the command
// that reads its time and the row are three parts only this lane runs
// together. The snapshot is opened as a database and holds the spaces boot
// created, so it is a copy of the vault and not an empty file under the name.
// That case runs first, on the vault boot left.
//
// Globals (`$`, `$$`, `browser`, `expect`) come from @wdio/globals — see
// helpers.ts.
// ---------------------------------------------------------------------------

import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import {
  ACTION_TIMEOUT,
  appVaultDir,
  chooseSelectOption,
  dailySnapshots,
  invoke,
  isoDay,
  NAV_TIMEOUT,
  navigateTo,
  openDataTab,
  openNewPage,
  openSettingsTab,
  runScopedMarker,
  typeInputVerified,
  typeMarkerVerified,
  waitForAppReady,
} from './helpers'
import {
  hhmm,
  notifications,
  reminderMinute,
  startNotifyMonitor,
  stopNotifyMonitor,
  waitForNotification,
} from './notify-monitor'

const TASK_A = runScopedMarker('wdio-remind-first')
const TASK_B = runScopedMarker('wdio-remind-spanish')
const EDITOR = '[data-testid="block-editor"] [contenteditable="true"]'
const DATE_PICKER = '[data-testid="date-picker-popup"]'
const SWITCH = '[data-testid="notifications-enabled-switch"]'
const TIME_INPUT = '[data-testid="notifications-reminder-time"]'

/** A page holding one block, `task`, still in its editor; resolves the block's id. */
async function seedTask(task: string): Promise<string> {
  await openNewPage(runScopedMarker(`${task}-page`))
  await typeMarkerVerified(task)
  const id = await browser.execute(
    (sel: string) =>
      document.querySelector(sel)?.closest('[data-block-id]')?.getAttribute('data-block-id') ?? '',
    EDITOR,
  )
  if (id === '') throw new Error(`the block holding ${task} has no data-block-id`)
  return id
}

/** A page holding one block, `task`, due on `day` through `/due`. */
async function seedTaskDue(task: string, day: string): Promise<void> {
  const id = await seedTask(task)
  await browser.keys(['End'])
  await browser.keys([' '])
  for (const ch of '/due') await browser.keys([ch])
  const dueItem = $('#suggestion-due')
  await dueItem.waitForClickable({ timeout: ACTION_TIMEOUT })
  await dueItem.click()
  await typeInputVerified(`${DATE_PICKER} input[aria-label="Type a date"]`, day)
  await browser.keys(['Enter'])
  await $(DATE_PICKER).waitForExist({ reverse: true, timeout: ACTION_TIMEOUT })
  // The chip renders once `set_due_date` has answered.
  await $(`[data-block-id="${id}"] .due-date-chip`).waitForDisplayed({ timeout: ACTION_TIMEOUT })
  await navigateTo('Journal')
}

/** The Tasks & reminders tab's switch and time, once its load has answered with `time`. */
async function reminderSettingsShown(time: string): Promise<{ enabled: string | null }> {
  await openSettingsTab('notifications')
  await browser.waitUntil(async () => (await $(TIME_INPUT).getValue()) === time, {
    timeout: NAV_TIMEOUT,
    timeoutMsg: `the re-opened tab does not show the reminder time ${time}`,
  })
  return { enabled: await $(SWITCH).getAttribute('aria-checked') }
}

function snapshots(): string[] {
  return dailySnapshots(appVaultDir())
}

/** How many of `ids` the database file at `file` holds as blocks. */
function blocksHeld(file: string, ids: string[]): number {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const held = db.prepare('SELECT count(*) AS n FROM blocks WHERE id = ?')
    return ids.filter((id) => (held.get(id) as { n: number }).n === 1).length
  } finally {
    db.close()
  }
}

describe('Agaric real-backend due-task reminder (#5741) @journal @boot @settings @editor', () => {
  // The day the reminders are on for, from the case that turns them on.
  let reminderDay = ''

  before(async () => {
    await startNotifyMonitor()
    await waitForAppReady()
  })

  after(() => {
    stopNotifyMonitor()
  })

  it('writes one snapshot of the vault after boot and Settings › Data says when (#6554)', async () => {
    const spaces = await invoke<{ id: string }[]>('list_spaces')
    expect(spaces.length).toBeGreaterThan(0)

    await browser.waitUntil(() => snapshots().length > 0, {
      timeout: NAV_TIMEOUT,
      timeoutMsg: 'no daily snapshot appeared beside the database',
    })
    const taken = snapshots()
    expect(taken).toHaveLength(1)
    const held = blocksHeld(
      path.join(appVaultDir(), taken[0] as string),
      spaces.map((space) => space.id),
    )
    expect(held).toBe(spaces.length)

    await openDataTab()
    const status = $('[data-testid="snapshot-status"]')
    await status.waitForDisplayed({ timeout: NAV_TIMEOUT })
    expect(await status.getText()).toContain('Last snapshot:')
  })

  it('reminders on at the current minute, with a task due that day', async () => {
    const at = reminderMinute(new Date())
    const time = hhmm(at)

    reminderDay = isoDay(at)
    await seedTaskDue(TASK_A, reminderDay)

    await openSettingsTab('notifications')
    const toggle = $(SWITCH)
    await toggle.waitForClickable({ timeout: ACTION_TIMEOUT })
    expect(await toggle.getAttribute('aria-checked')).toBe('false')
    await toggle.click()
    await $(TIME_INPUT).waitForEnabled({ timeout: ACTION_TIMEOUT })
    // WebKitGTK's time field ignores WebDriver keys, so set the value the way
    // React reads it: the native setter, then an `input` event.
    await browser.execute(
      (sel: string, value: string) => {
        const input = document.querySelector<HTMLInputElement>(sel)
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
          input,
          value,
        )
        input?.dispatchEvent(new Event('input', { bubbles: true }))
      },
      TIME_INPUT,
      time,
    )

    await navigateTo('Journal')
    expect(await reminderSettingsShown(time)).toEqual({ enabled: 'true' })
  })

  it('notifies the due task once it is time', async () => {
    await waitForNotification(TASK_A)
    expect(notifications().filter((n) => n.summary === TASK_A)).toEqual([
      { summary: TASK_A, body: 'Due today' },
    ])
  })

  it('speaks the UI language: a task due after a switch to Español is reminded in Spanish', async () => {
    const id = await seedTask(TASK_B)
    await openSettingsTab('general')
    await chooseSelectOption('#language-select', 'Español')
    // React has drawn the Spanish catalog, so the effect that stores the words has run.
    await browser.waitUntil(
      async () => (await $('label[for="language-select"]').getText()) === 'Idioma',
      { timeout: ACTION_TIMEOUT, timeoutMsg: 'the shell never switched to Español' },
    )

    await invoke('set_due_date', { blockId: id, date: reminderDay })

    await waitForNotification(TASK_B)
    expect(notifications().filter((n) => n.summary === TASK_B)).toEqual([
      { summary: TASK_B, body: 'Vence hoy' },
    ])
  })
})
