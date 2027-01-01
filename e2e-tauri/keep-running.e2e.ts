// ---------------------------------------------------------------------------
// Real-backend *Keep running when I close the window*: the window manager's
// close, a second launch, the tray icon's menu and the reminder job behind a
// hidden window. The mock has no window, no process and no session bus.
//
// The window is closed as a person closes it, with openbox's Alt+F4 at the X
// server. The tray icon is a D-Bus object, so no panel is needed to use it: the
// spec reads the menu and presses its entries over the bus, as a panel does.
//
// The order is the app's own life: the case that ends the process with *Quit*
// starts it again, and the ones that close it with the switch off go last.
//
// Ending the app keeps a save that waits behind an unanswered one: the spec
// holds the database's write lock, so the first save cannot be answered until
// the window is gone.
//
// No desktop ends a session here, so `e2e_session_portal` stands in for the
// portal that reports it (`src-tauri/src/linux_session.rs`), and that names
// GNOME's monospace font (`linux_fonts.rs`).
//
// Globals (`$`, `$$`, `browser`, `expect`) come from @wdio/globals — see
// helpers.ts.
// ---------------------------------------------------------------------------

import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'

import {
  ACTION_TIMEOUT,
  APP_BINARY,
  NAV_TIMEOUT,
  appEnvironment,
  appPids,
  appVaultDir,
  blockStaticByMarker,
  caretToEnd,
  invoke,
  isoDay,
  navigateTo,
  openNewPage,
  openSettingsTab,
  pressChord,
  reopenPageHolding,
  reopenPageByTitle,
  restartApp,
  runScopedMarker,
  typeMarkerVerified,
  waitForAppReady,
} from './helpers'
import {
  dbusSend,
  hhmm,
  notifications,
  reminderMinute,
  startNotifyMonitor,
  stopNotifyMonitor,
  waitForNotification,
} from './notify-monitor'
import { readRows } from './screen-reader'

const PAGE = runScopedMarker('wdio-tray-page')
const LAST_PAGE = runScopedMarker('wdio-tray-later')
const LINE = runScopedMarker('wdio-tray-line')
const TASK = runScopedMarker('wdio-tray-task')
const LAST_LINE = runScopedMarker('wdio-tray-last')
const QUEUED_AT_QUIT = runScopedMarker('wdio-queued-quit')
const QUEUED_AT_CLOSE = runScopedMarker('wdio-queued-close')
const QUEUED_AT_SIGTERM = runScopedMarker('wdio-queued-term')
const QUEUED_AT_QUERY = runScopedMarker('wdio-queued-query')
const QUEUED_AT_SESSION_END = runScopedMarker('wdio-queued-end')
/** What a page's `monospace` is by itself, and another installed font, of a format WebKit draws. */
const FONTCONFIG_FONT = fontFamilies('fc-match', '-f', '%{family[0]}\\n', 'monospace')[0] ?? ''
const GNOME_FONT =
  fontFamilies('fc-list', ':lang=en:fontformat=TrueType', '-f', '%{family[0]}\\n').find(
    (family) => /^[A-Za-z ]+$/.test(family) && !/mono/i.test(family),
  ) ?? ''
const EDITOR = '[data-testid="block-editor"] [contenteditable="true"]'
const SWITCH = '#keep-running-toggle'

function fontFamilies(command: string, ...args: string[]): string[] {
  return execFileSync(command, args, { encoding: 'utf8' }).trim().split('\n').toSorted()
}

function theApp(): number {
  const pids = appPids()
  expect(pids).toHaveLength(1)
  return pids[0] as number
}

/** The bus name of the app's tray icon, if it has one. */
function trayIcon(): string | undefined {
  const names = dbusSend(
    'org.freedesktop.DBus',
    '/org/freedesktop/DBus',
    'org.freedesktop.DBus.ListNames',
  )
  return /org\.kde\.StatusNotifierItem-[\d-]+/.exec(names)?.[0]
}

/** The tray menu's entries: label to id. */
function trayMenu(): Map<string, string> {
  const layout = dbusSend(
    trayIcon() ?? '',
    '/MenuBar',
    'com.canonical.dbusmenu.GetLayout',
    'int32:0',
    'int32:-1',
    'array:string:label',
  )
  const entries = layout.matchAll(
    /int32 (\d+)\s+array \[\s+dict entry\(\s+string "label"\s+variant\s+string "([^"]*)"/g,
  )
  return new Map([...entries].map((entry) => [entry[2] ?? '', entry[1] ?? '']))
}

function pressInTray(label: string): void {
  const id = trayMenu().get(label)
  if (id === undefined) throw new Error(`the tray menu has no ${label}`)
  dbusSend(
    trayIcon() ?? '',
    '/MenuBar',
    'com.canonical.dbusmenu.Event',
    `int32:${id}`,
    'string:clicked',
    'variant:int32:0',
    'uint32:0',
  )
}

/** A left click on the icon, as a panel reports it. */
function clickTrayIcon(): void {
  dbusSend(
    trayIcon() ?? '',
    '/StatusNotifierItem',
    'org.kde.StatusNotifierItem.Activate',
    'int32:0',
    'int32:0',
  )
}

function xdotool(...args: string[]): string {
  return execFileSync('xdotool', args, { encoding: 'utf8' }).trim()
}

/** Asked of X: a WebDriver call that lands while the page is being hidden is never answered. */
async function waitForWindow(state: 'visible' | 'hidden'): Promise<void> {
  await browser.waitUntil(
    () => {
      const { stdout } = spawnSync('xdotool', ['search', '--onlyvisible', '--name', 'Agaric$'], {
        encoding: 'utf8',
      })
      return Promise.resolve((stdout.trim() !== '') === (state === 'visible'))
    },
    { timeout: ACTION_TIMEOUT, timeoutMsg: `the window never became ${state}` },
  )
}

async function closeWindow(): Promise<void> {
  pressChord('alt+F4')
  await waitForWindow('hidden')
}

/** Start the app again as its launcher does; it hands over to the running one. */
function launchAgain(): void {
  const { status, error } = spawnSync(APP_BINARY, [], {
    env: Object.fromEntries(appEnvironment()),
    timeout: ACTION_TIMEOUT,
  })
  if (status !== 0)
    throw new Error(`the second launch did not hand over: ${status}`, { cause: error })
}

/** Before `QUIT_LIMIT` in `tray.rs`, 10 s. */
const BEFORE_QUIT_LIMIT = 8000

async function waitForNoApp(timeout = ACTION_TIMEOUT): Promise<void> {
  await browser.waitUntil(() => Promise.resolve(appPids().length === 0), {
    timeout,
    timeoutMsg: 'the app is still running',
  })
}

/** Press the switch and wait until the backend has stored `wanted`. */
async function setSwitch(wanted: boolean): Promise<void> {
  await openSettingsTab('general')
  const toggle = $(SWITCH)
  await toggle.waitForClickable({ timeout: ACTION_TIMEOUT })
  expect(await toggle.getAttribute('aria-checked')).toBe(String(!wanted))
  await toggle.click()
  await toggle.waitForEnabled({ timeout: ACTION_TIMEOUT })
  expect(await invoke('get_keep_running')).toBe(wanted)
}

/** Type `key` at the end of the block that reads `shown`, and leave the block. */
async function addToBlock(shown: string, key: string): Promise<void> {
  await blockStaticByMarker(shown).waitForClickable({ timeout: ACTION_TIMEOUT })
  await blockStaticByMarker(shown).click()
  await $(EDITOR).waitForDisplayed({ timeout: ACTION_TIMEOUT })
  await caretToEnd()
  await browser.keys([key])
  await browser.keys(['Escape'])
  await blockStaticByMarker(`${shown}${key}`).waitForDisplayed({ timeout: ACTION_TIMEOUT })
}

/** Openbox draws no border around a maximized window, so it is as wide as the screen. */
function isMaximized(): boolean {
  const width = /WIDTH=(\d+)/.exec(
    xdotool('getwindowgeometry', '--shell', xdotool('getactivewindow')),
  )?.[1]
  return width === xdotool('getdisplaygeometry').split(' ')[0]
}

async function waitForMaximized(): Promise<void> {
  await browser.waitUntil(() => Promise.resolve(isMaximized()), {
    timeout: ACTION_TIMEOUT,
    timeoutMsg: 'the window is not maximized',
  })
}

/** What the web view paints where the page paints nothing. */
async function colourBehindPage(): Promise<number[]> {
  const style = (css: string) =>
    browser.execute((text: string) => {
      document.documentElement.style.cssText = text
      document.body.style.cssText = text
    }, css)
  await style('background: transparent !important')
  await browser.execute(() => document.getElementById('root')?.style.setProperty('opacity', '0'))
  const png = await browser.takeScreenshot()
  await style('')
  await browser.execute(() => document.getElementById('root')?.style.removeProperty('opacity'))
  return browser.execute(async (base64: string) => {
    const picture = new Image()
    picture.src = `data:image/png;base64,${base64}`
    await picture.decode()
    const context = document.createElement('canvas').getContext('2d')
    context?.drawImage(picture, 0, 0)
    return [...(context?.getImageData(5, 5, 1, 1).data ?? [])].slice(0, 3)
  }, png)
}

/** Leave every save unanswered until the returned function is called. */
function holdWriteLock(): () => void {
  const vault = new DatabaseSync(join(appVaultDir(), 'notes.db'))
  vault.exec('BEGIN IMMEDIATE')
  return () => vault.close()
}

/** What the vault holds of the block that starts with `marker`. */
function storedBlock(marker: string): unknown {
  const vault = new DatabaseSync(join(appVaultDir(), 'notes.db'), { readOnly: true })
  try {
    return vault
      .prepare("SELECT content FROM blocks WHERE block_type = 'content' AND content LIKE ?")
      .get(`${marker}%`)?.['content']
  } finally {
    vault.close()
  }
}

interface SessionPortal {
  /** Have the portal tell the app that the session is in `state`. */
  report(state: 'query-end' | 'ending'): void
  /** How many times the app has answered. */
  answers(): number
  /** Wait until the app has asked for its monitor. */
  monitored(): Promise<void>
  stop(): void
}

/**
 * Start `e2e_session_portal` in place of the desktop's portal, with `font` set as GNOME's
 * monospace one; an app started after it asks it for a monitor and for the font.
 */
async function startSessionPortal(font: string): Promise<SessionPortal> {
  const child = spawn(
    join(import.meta.dirname, '..', 'src-tauri', 'target', 'debug', 'e2e_session_portal'),
    [font],
    { stdio: ['pipe', 'pipe', 'inherit'] },
  )
  const printed: string[] = []
  createInterface(child.stdout).on('line', (line) => printed.push(line))
  const heard = async (word: string): Promise<void> => {
    await browser.waitUntil(() => Promise.resolve(printed.includes(word)), {
      timeout: ACTION_TIMEOUT,
      timeoutMsg: `the portal never printed ${word}, only: ${printed.join(' ')}`,
    })
  }
  await heard('ready')
  return {
    report: (state) => void child.stdin.write(`${state}\n`),
    answers: () => printed.filter((line) => line === 'answered').length,
    monitored: () => heard('monitor'),
    stop: () => void child.kill(),
  }
}

/**
 * On a new page `marker`, end the app by `end` with a save of its block
 * unanswered and a second one waiting for it, then start it again and wait for
 * the second one's text. The window is maximized, and comes back so.
 */
async function expectQueuedSaveKept(marker: string, end: () => void): Promise<void> {
  const page = `${marker}-page`
  // What a double click on a title bar calls.
  if (!isMaximized()) await invoke('plugin:window|internal_toggle_maximize')
  await waitForMaximized()
  await openNewPage(page)
  await typeMarkerVerified(marker)
  await reopenPageHolding(page, marker)
  const release = holdWriteLock()
  try {
    await addToBlock(marker, 'a')
    await addToBlock(`${marker}a`, 'b')
    end()
    await waitForWindow('hidden')
    // Longer than *Quit* used to give the saves, whatever was unanswered.
    await sleep(1500)
  } finally {
    release()
  }
  await waitForNoApp()

  await browser.reloadSession()
  await waitForAppReady()
  await reopenPageByTitle(page)
  await blockStaticByMarker(marker).waitForDisplayed({ timeout: NAV_TIMEOUT })
  expect(await blockStaticByMarker(marker).getText()).toBe(`${marker}ab`)
  await waitForMaximized()
}

describe('Agaric real-backend keep running with the window closed (#7622) @settings @journal @editor @boot', () => {
  before(async () => {
    await startNotifyMonitor()
    await waitForAppReady()
  })

  let portal: SessionPortal | undefined

  after(() => {
    stopNotifyMonitor()
    portal?.stop()
  })

  it('makes no icon until the switch is on', async () => {
    expect(trayIcon()).toBeUndefined()

    await setSwitch(true)

    expect([...trayMenu().keys()].filter(Boolean)).toEqual([
      'Open Agaric',
      'Quick capture',
      'Today',
      'Quit',
    ])
  })

  it('hides on close and says so, and a second launch brings it back in the same process with the line being typed', async () => {
    const pid = theApp()
    const win = xdotool('getactivewindow')
    // The first key xdotool presses makes openbox let go of its shortcuts and
    // take them again, and an Alt+F4 in between goes to the page. The move below
    // is answered once it has them back.
    xdotool('key', 'shift')
    // Away from where openbox puts a new window.
    xdotool('windowmove', '--sync', win, '140', '90')
    const place = xdotool('getwindowgeometry', win)
    await openNewPage(PAGE)
    await typeMarkerVerified(LINE)

    await closeWindow()

    await waitForNotification('Agaric keeps running')
    launchAgain()
    await waitForWindow('visible')
    expect(theApp()).toBe(pid)
    await browser.waitUntil(() => Promise.resolve(xdotool('getwindowgeometry', win) === place), {
      timeout: ACTION_TIMEOUT,
      timeoutMsg: `the window came back somewhere else than ${place}`,
    })
    expect(await $('[aria-label="Page title"]').getText()).toBe(PAGE)
    await navigateTo('Journal')
    await reopenPageByTitle(PAGE)
    await blockStaticByMarker(LINE).waitForDisplayed({ timeout: NAV_TIMEOUT })
  })

  it('announces a task due now while the window is hidden', async () => {
    await openNewPage(runScopedMarker('wdio-tray-task-page'))
    await typeMarkerVerified(TASK)
    const blockId = await browser.execute(
      (sel: string) =>
        document.querySelector(sel)?.closest('[data-block-id]')?.getAttribute('data-block-id'),
      EDITOR,
    )
    await navigateTo('Journal')
    const at = reminderMinute(new Date())
    await invoke('set_reminder_settings', { settings: { enabled: true, time: hhmm(at) } })

    await closeWindow()
    await invoke('set_due_date', { blockId, date: isoDay(at) })
    await waitForNotification(TASK)

    await waitForWindow('hidden')
    expect(notifications().filter((n) => n.summary === TASK)).toEqual([
      { summary: TASK, body: 'Due today' },
    ])
  })

  it('opens the window as it was from the tray, and today from another view', async () => {
    pressInTray('Open Agaric')
    await waitForWindow('visible')
    await openSettingsTab('general')

    await closeWindow()
    clickTrayIcon()
    await waitForWindow('visible')
    await $(SWITCH).waitForDisplayed({ timeout: ACTION_TIMEOUT })

    await closeWindow()
    pressInTray('Today')
    await waitForWindow('visible')
    await $('[data-testid="date-display"]').waitForDisplayed({ timeout: NAV_TIMEOUT })
  })

  it('opens Quick capture from the tray, and is hidden again once it closes', async () => {
    await closeWindow()
    pressInTray('Quick capture')
    await waitForWindow('visible')
    const dialog = $('[role="dialog"]*=Quick capture')
    await dialog.waitForDisplayed({ timeout: ACTION_TIMEOUT })
    await browser.keys(['Escape'])
    await waitForWindow('hidden')
    pressInTray('Open Agaric')
    await waitForWindow('visible')
    // Asked last: a hidden window holds the dialog's closing animation.
    await dialog.waitForExist({ reverse: true, timeout: ACTION_TIMEOUT })
  })

  it('Quit ends the app and keeps the line being typed; the icon is back at the next start', async () => {
    await openNewPage(LAST_PAGE)
    await typeMarkerVerified(LAST_LINE)

    pressInTray('Quit')
    await waitForNoApp()

    await browser.reloadSession()
    await waitForAppReady()
    await reopenPageByTitle(LAST_PAGE)
    await blockStaticByMarker(LAST_LINE).waitForDisplayed({ timeout: NAV_TIMEOUT })
    await browser.waitUntil(() => Promise.resolve(trayIcon() !== undefined), {
      timeout: ACTION_TIMEOUT,
      timeoutMsg: 'the icon did not come back with the app',
    })
  })

  it('Ctrl+Q ends the app too, while closing its window would not, and keeps the size (#8058)', async () => {
    expect(await invoke('get_keep_running')).toBe(true)
    const size = () => browser.execute(() => `${window.innerWidth},${window.innerHeight}`)
    const before = await size()
    const resize = (to: string) =>
      xdotool('windowsize', '--sync', xdotool('getactivewindow'), ...to.split(','))
    const opensAt = (wanted: string) =>
      browser.waitUntil(async () => (await size()) === wanted, {
        timeout: ACTION_TIMEOUT,
        timeoutMsg: `the window is not ${String(wanted)}`,
      })
    resize('940,660')
    await opensAt('940,660')
    pressChord('ctrl+q')
    await waitForNoApp()

    await browser.reloadSession()
    await waitForAppReady()
    await opensAt('940,660')
    resize(before)
    await opensAt(before)
  })

  it('opens on the colour and at the size kept for it, and keeps its own (#8058)', async () => {
    // The page's own pixels: the window-state plugin's are the screen's, so a screen of another
    // scale would halve or double the window.
    const kept = join(appVaultDir(), 'window-start.json')
    const read = () => JSON.parse(readFileSync(kept, 'utf8'))
    const size = () => browser.execute(() => [window.innerWidth, window.innerHeight])
    const before = await size()
    const hasSize = (wanted: number[]) =>
      browser.waitUntil(async () => String(await size()) === String(wanted), {
        timeout: ACTION_TIMEOUT,
        timeoutMsg: `the window is not ${String(wanted)}`,
      })
    await restartApp('close', () => {
      writeFileSync(kept, JSON.stringify({ background: [200, 30, 30], size: [820, 610] }))
    })

    await hasSize([820, 610])
    expect(await colourBehindPage()).toEqual([200, 30, 30])
    expect(read().background).not.toEqual([200, 30, 30])

    xdotool('windowsize', '--sync', xdotool('getactivewindow'), ...before.map(String))
    await hasSize(before)
    await closeWindow()
    expect(read().size).toEqual(before)
    launchAgain()
    await waitForWindow('visible')
  })

  it('Quit keeps a save that waits behind an unanswered one', async () => {
    await expectQueuedSaveKept(QUEUED_AT_QUIT, () => pressInTray('Quit'))
  })

  it('with the switch off, the icon is gone and closing ends the process', async () => {
    await setSwitch(false)
    await browser.waitUntil(() => Promise.resolve(trayIcon() === undefined), {
      timeout: ACTION_TIMEOUT,
      timeoutMsg: 'the icon outlived the switch',
    })

    pressChord('alt+F4')

    await waitForNoApp()
    // The suite's own last check needs a running app; the switch stayed off in it.
    await browser.reloadSession()
    await waitForAppReady()
    expect(await invoke('get_keep_running')).toBe(false)
    expect(trayIcon()).toBeUndefined()
  })

  it('closing keeps a save that waits behind an unanswered one', async () => {
    await expectQueuedSaveKept(QUEUED_AT_CLOSE, () => pressChord('alt+F4'))
  })

  it('SIGTERM keeps a save that waits behind an unanswered one', async () => {
    await expectQueuedSaveKept(QUEUED_AT_SIGTERM, () => process.kill(theApp(), 'SIGTERM'))
  })

  it('SIGTERM to all its processes, as at the end of a session, does not hold the app up', async () => {
    const pid = theApp()
    const webKit = execFileSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' })
    for (const each of [pid, ...webKit.trim().split('\n').map(Number)])
      process.kill(each, 'SIGTERM')

    await waitForNoApp(BEFORE_QUIT_LIMIT)
    await browser.reloadSession()
    await waitForAppReady()
  })

  it('loads the page again when its process ends, and ends the app when it goes on ending (#8272)', async () => {
    const page = runScopedMarker('wdio-page-ends-page')
    const line = runScopedMarker('wdio-page-ends')
    await openNewPage(page)
    await typeMarkerVerified(line)
    await reopenPageHolding(page, line)
    const pid = theApp()
    const endPage = () => spawnSync('pkill', ['-KILL', '-P', String(pid), 'WebKitWebProc']).status

    expect(endPage()).toBe(0)
    // Read off the accessibility bus: the WebDriver session ended with the process.
    let answer: unknown
    await browser
      .waitUntil(
        () => {
          try {
            answer = readRows().map(({ text }) => text)
          } catch (error) {
            answer = error
          }
          return Promise.resolve(JSON.stringify(answer).includes(line))
        },
        { timeout: NAV_TIMEOUT },
      )
      .catch(() => {
        throw new Error(`the page was not loaded again: ${String(answer)}`)
      })
    expect(theApp()).toBe(pid)

    // Ended before it listens or within ten seconds: `tray.rs`'s own tests tell the two apart.
    await browser.waitUntil(
      () => {
        endPage()
        return Promise.resolve(appPids().length === 0)
      },
      { timeout: ACTION_TIMEOUT, timeoutMsg: 'the page is loaded again without end' },
    )
    await browser.reloadSession()
    await waitForAppReady()
  })

  it('closing keeps a page title being typed', async () => {
    const page = runScopedMarker('wdio-title')
    await openNewPage(page)
    await $('[aria-label="Page title"]').click()
    await browser.keys(['End', 'Z'])

    pressChord('alt+F4')
    await waitForNoApp()

    await browser.reloadSession()
    await waitForAppReady()
    await reopenPageByTitle(`${page}Z`)
  })

  it('closing ends the process at once while a page that is loading does not listen yet', async () => {
    // A page like the one a reload shows until it listens, held there: its image
    // is never answered. That the image is asked for says the page is up.
    let imageAsked = false
    const server = createServer((request, response) => {
      if (request.url === '/') {
        response.setHeader('content-type', 'text/html')
        response.end('<img src="/image">')
      } else if (request.url === '/image') imageAsked = true
    }).listen(0, '127.0.0.1')
    try {
      await once(server, 'listening')
      const { port } = server.address() as AddressInfo
      await browser.execute((url: string) => {
        window.location.href = url
      }, `http://127.0.0.1:${port}/`)
      await browser.waitUntil(() => Promise.resolve(imageAsked), {
        timeout: ACTION_TIMEOUT,
        timeoutMsg: 'the held page never came up',
      })

      pressChord('alt+F4')

      await waitForNoApp(BEFORE_QUIT_LIMIT)
    } finally {
      server.closeAllConnections()
      server.close()
    }
    await browser.reloadSession()
    await waitForAppReady()
  })

  it('closing ends the process though a save is never answered', async () => {
    const page = runScopedMarker('wdio-unanswered-page')
    const line = runScopedMarker('wdio-unanswered')
    await openNewPage(page)
    await typeMarkerVerified(line)
    await reopenPageHolding(page, line)
    const release = holdWriteLock()
    try {
      await addToBlock(line, 'a')
      const win = xdotool('getactivewindow')
      pressChord('alt+F4')
      // The process stays while its database upkeep waits for the lock, so the
      // window is watched. The frontend gives up on the save and its draft, and
      // ends the app, only after about 30 s.
      await browser.waitUntil(
        () => Promise.resolve(spawnSync('xdotool', ['getwindowname', win]).status !== 0),
        { timeout: 20_000, timeoutMsg: 'the window waits for the save without end' },
      )
    } finally {
      release()
    }
    await waitForNoApp()
    await browser.reloadSession()
    await waitForAppReady()
  })

  /** The portal says `state`: the app answers once a save that waits is in, and goes on. */
  async function expectSavedAndAppGoesOn(marker: string, state: 'query-end' | 'ending') {
    const pid = theApp()
    const before = portal?.answers() ?? 0
    const page = `${marker}-page`
    await openNewPage(page)
    await typeMarkerVerified(marker)
    await reopenPageHolding(page, marker)
    const release = holdWriteLock()
    try {
      await addToBlock(marker, 'a')
      await addToBlock(`${marker}a`, 'b')
      portal?.report(state)
      // Longer than the second a portal waits for the answer.
      await sleep(1500)
      expect(portal?.answers()).toBe(before)
    } finally {
      release()
    }
    await browser.waitUntil(() => Promise.resolve(portal?.answers() === before + 1), {
      timeout: ACTION_TIMEOUT,
      timeoutMsg: 'the app never answered the portal',
    })
    expect(storedBlock(marker)).toBe(`${marker}ab`)

    // The user, or another app, kept the session.
    expect(theApp()).toBe(pid)
    await waitForWindow('visible')
    await addToBlock(`${marker}ab`, 'c')
    await reopenPageHolding(page, `${marker}abc`)
  }

  it('a session that asks whether it may end is answered once a save that waits is in, and the app goes on', async () => {
    portal = await startSessionPortal(`${GNOME_FONT} 11`)
    await restartApp()
    await portal.monitored()
    await expectSavedAndAppGoesOn(QUEUED_AT_QUERY, 'query-end')
  })

  // Plasma says so before a log-out that can still be cancelled, and goes on saying it.
  it('a session that says it is ending has a save that waits put in too, and the app goes on', async () => {
    await expectSavedAndAppGoesOn(QUEUED_AT_SESSION_END, 'ending')
  })

  it('code is in the monospace font set in GNOME, not in the one of fontconfig (#8269)', async () => {
    const widths = () =>
      browser.execute(
        (fonts) => {
          const sample = document.createElement('span')
          sample.textContent = 'iiiiiiiiWWWW'
          document.body.append(sample)
          const measured = fonts.map((font) => {
            sample.style.fontFamily = font
            return sample.getBoundingClientRect().width
          })
          sample.remove()
          return measured
        },
        ['var(--font-mono)', `'${GNOME_FONT}'`, `'${FONTCONFIG_FONT}'`],
      )
    const [, gnome, fontconfig] = await widths()
    expect(gnome).not.toBe(fontconfig)
    await browser.waitUntil(async () => (await widths())[0] === gnome, {
      timeout: ACTION_TIMEOUT,
      timeoutMsg: `code is not in ${GNOME_FONT}`,
    })
  })
})
