/**
 * The OS side of a notification: `dbus-monitor` on the session bus sees the
 * app's `Notify` call whether or not a notification daemon answers it.
 */

import { type ChildProcess, execFileSync, spawn } from 'node:child_process'

import { ACTION_TIMEOUT } from './helpers'

const NOTIFY_MATCH = "type='method_call',interface='org.freedesktop.Notifications',member='Notify'"
// Seeding plus one tick fits in this, so a minute this close to midnight moves to midnight.
const ROLLOVER_MARGIN_MS = 120_000
// The margin, a tick, and slack.
const REMINDER_TIMEOUT = 240_000

let monitor: ChildProcess | undefined
let monitorLog = ''
let monitorExit = ''

/** Start `dbus-monitor` on the session bus and resolve once it is monitoring. */
export function startNotifyMonitor(): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('dbus-monitor', ['--session', NOTIFY_MATCH], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    monitor = child
    let stderr = ''
    const timer = setTimeout(
      () => reject(new Error(`dbus-monitor never started monitoring: ${stderr}`)),
      ACTION_TIMEOUT,
    )
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    child.stdout?.on('data', (chunk: Buffer) => {
      monitorLog += chunk.toString()
      // The bus names the monitor's connection as it becomes a monitor.
      if (monitorLog.includes('member=NameAcquired')) {
        clearTimeout(timer)
        resolve()
      }
    })
    child.on('error', (err) => {
      clearTimeout(timer)
      reject(new Error(`dbus-monitor failed to start; the lane needs dbus-bin: ${err.message}`))
    })
    child.on('exit', (code, signal) => {
      clearTimeout(timer)
      monitorExit = `dbus-monitor exited (${code ?? signal}): ${stderr}`
      reject(new Error(monitorExit))
    })
  })
}

export function stopNotifyMonitor(): void {
  monitor?.kill()
}

function notifyCalls(): string[] {
  return monitorLog.split(/\n(?=\S)/).filter((message) => message.includes('member=Notify'))
}

/** The captured `Notify` calls' summary and body (their third and fourth top-level strings). */
export function notifications(): { summary: string; body: string }[] {
  return notifyCalls().map((message) => {
    const strings = [...message.matchAll(/^ {3}string "(.*)"$/gm)].map((m) => m[1] ?? '')
    return { summary: strings[2] ?? '', body: strings[3] ?? '' }
  })
}

/** Whether the connection that sent the notification titled `summary` is still on the bus. */
export function senderIsOnTheBus(summary: string): boolean {
  const message = notifyCalls().find((call) => call.includes(`string "${summary}"`))
  const sender = /sender=(\S+)/.exec(message ?? '')?.[1]
  if (sender === undefined) throw new Error(`no Notify for ${summary} was captured`)
  return dbusSend(
    'org.freedesktop.DBus',
    '/org/freedesktop/DBus',
    'org.freedesktop.DBus.NameHasOwner',
    `string:${sender}`,
  ).includes('boolean true')
}

/** Wait until a notification titled `summary` has been captured. */
export async function waitForNotification(summary: string): Promise<void> {
  await browser.waitUntil(
    () => Promise.resolve(notifications().some((n) => n.summary === summary)),
    {
      timeout: REMINDER_TIMEOUT,
      interval: 2_000,
      timeoutMsg:
        `no Notify for ${summary} reached the session bus; captured ` +
        `${JSON.stringify(notifications())} ${monitorExit}`,
    },
  )
}

/** The reminder minute: now, or the coming midnight when the first run could fall past it. */
export function reminderMinute(now: Date): Date {
  const midnight = new Date(now)
  midnight.setHours(24, 0, 0, 0)
  return midnight.getTime() - now.getTime() < ROLLOVER_MARGIN_MS ? midnight : now
}

/** The value `reminders.time` stores for `at`. */
export function hhmm(at: Date): string {
  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`
}

export function dbusSend(dest: string, path: string, ...call: string[]): string {
  return execFileSync(
    'dbus-send',
    ['--session', '--print-reply', `--dest=${dest}`, path, ...call],
    { encoding: 'utf8' },
  )
}
