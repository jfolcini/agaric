import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { expect, expectNoHorizontalOverflow, test } from './helpers'

/**
 * What the boot gate shows while the app cannot load its spaces: the failure
 * with a retry, the wait for a backend that is still starting, and the reason
 * a backend gave for never starting. The fault is a `list_spaces` that rejects
 * until the spec clears `__failListSpaces`; the wrapper has to be in place
 * before the mock installs `invoke`, so it wraps the assignment as
 * `boot-ipc-counts.spec.ts` does.
 */

const FAULT = 'database is locked'
/** What Tauri answers a command with while `setup` has not registered its state. */
const BACKEND_STARTING =
  'state not managed for field `pool` on command `list_spaces`. You must call `.manage()` before using this command'
/** `vault_too_old_refusal` (`src-tauri/src/db/pool.rs`) on a phone, as `setup_app` keeps it for the command. */
const TOO_OLD =
  "Invalid operation: This vault's database is at version 47: it was last opened by Agaric 0.4.0 or older, or by an update to 0.5.0 that did not finish. This version of Agaric cannot upgrade it without losing its properties, tags and attachments. A phone cannot go back to Agaric 0.5.0 to upgrade it. If this phone is paired with another device that has your notes, uninstall Agaric, install it again and pair the two again: the notes come back from the other device, without what this phone had not synced. If this phone was never paired, do not uninstall Agaric or clear its storage: either deletes your notes. The vault was not changed.\n\nRetry will show this again. To start Agaric again, remove it from the recent apps and open it."

declare global {
  interface Window {
    __failListSpaces?: boolean
    __listSpacesRefused?: number
  }
}

function failListSpacesUntilCleared(fault: { error: unknown; bootFailure: string | null }): void {
  window.__failListSpaces = true
  window.__listSpacesRefused = 0
  type Invoke = (cmd: string, args?: unknown, opts?: unknown) => Promise<unknown>
  let internals: Record<string, unknown> | undefined
  Object.defineProperty(window, '__TAURI_INTERNALS__', {
    configurable: true,
    get: () => internals,
    set(value: Record<string, unknown>) {
      internals = value
      let wrapped: Invoke | undefined
      Object.defineProperty(value, 'invoke', {
        configurable: true,
        get: () => wrapped,
        set: (fn: Invoke) => {
          wrapped = (cmd, args, opts) => {
            if (cmd === 'list_spaces' && window.__failListSpaces) {
              window.__listSpacesRefused = (window.__listSpacesRefused ?? 0) + 1
              return Promise.reject(fault.error)
            }
            if (cmd === 'get_boot_failure') return Promise.resolve(fault.bootFailure)
            return fn(cmd, args, opts)
          }
        },
      })
    },
  })
}

test('a failed boot shows its diagnostics, copies them, and Retry starts the app once the fault clears @boot', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.addInitScript(failListSpacesUntilCleared, {
    error: { kind: 'database', message: FAULT },
    bootFailure: null,
  })
  await page.goto('/')

  const gate = page.getByRole('alert').filter({ hasText: "Agaric couldn't open your notes" })
  await expect(gate).toContainText('They may still be fine.')
  await expect(gate).not.toContainText(FAULT)

  const diagnostics = page.getByTestId('boot-diagnostics')
  await expect(diagnostics).toHaveCount(0)
  await gate.getByRole('button', { name: 'Show details', exact: true }).click()
  await expect(diagnostics).toContainText(`Error: ${FAULT}`)

  await diagnostics.getByRole('button', { name: 'Copy diagnostics', exact: true }).click()
  await expect(diagnostics.getByRole('button', { name: 'Copied!', exact: true })).toBeVisible()
  const copied = await page.evaluate(() => navigator.clipboard.readText())
  expect(copied).toContain(`Error: ${FAULT}`)
  expect(copied).toContain('User-Agent: ')

  await gate.getByRole('button', { name: 'Hide details', exact: true }).click()
  await expect(diagnostics).toHaveCount(0)

  await page.evaluate(() => {
    window.__failListSpaces = false
  })
  await gate.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(gate).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Journal', exact: true })).toBeVisible()
})

test('a slow start says the notes are being made ready, then opens on the saved space @boot @spaces', async ({
  page,
}) => {
  await page.addInitScript((spaceId) => {
    localStorage.setItem(
      'agaric:space',
      JSON.stringify({ state: { currentSpaceId: spaceId }, version: 0 }),
    )
  }, SEED_IDS.SPACE_WORK)
  await page.addInitScript(failListSpacesUntilCleared, {
    error: BACKEND_STARTING,
    bootFailure: null,
  })
  await page.clock.install()
  await page.goto('/')

  const waiting = page.getByText('Getting your notes ready', { exact: false })
  await expect(waiting).toBeVisible()
  // Asked again every 100 ms: ten seconds of a backend that is still starting.
  await page.clock.runFor(10_000)
  expect(await page.evaluate(() => window.__listSpacesRefused)).toBeGreaterThanOrEqual(100)
  await expect(waiting).toBeVisible()

  await page.evaluate(() => {
    window.__failListSpaces = false
  })
  await expect(page.getByRole('combobox', { name: 'Switch space', exact: true })).toHaveText('Work')
  await expect(page.getByText("Agaric couldn't read your spaces", { exact: false })).toHaveCount(0)
})

test.describe('A backend that could not start, on a phone @boot @mobile', () => {
  test.use({ viewport: { width: 360, height: 640 } })

  test('the gate shows the reason the backend gave, and what a phone can do about it', async ({
    page,
  }) => {
    await page.addInitScript(failListSpacesUntilCleared, {
      error: BACKEND_STARTING,
      bootFailure: TOO_OLD,
    })
    await page.goto('/')

    const gate = page.getByRole('alert').filter({ hasText: "Agaric couldn't open your notes" })
    await expect(gate).toContainText('If this phone was never paired, do not uninstall Agaric')
    await expect(gate).toContainText('To start Agaric again, remove it from the recent apps')
    await expect(gate).not.toContainText('Invalid operation')
    await expectNoHorizontalOverflow(page)

    // With the details open the screen is taller than the phone: its top stays in reach.
    await gate.getByRole('button', { name: 'Show details', exact: true }).click()
    await expect(page.getByTestId('boot-diagnostics')).toBeVisible()
    const heading = gate.getByRole('heading', {
      name: "Agaric couldn't open your notes",
      exact: true,
    })
    await heading.scrollIntoViewIfNeeded()
    await expect(heading).toBeInViewport()
  })
})

test('a dark theme on a light system is dark before the app has loaded @boot @settings', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await page.addInitScript(() => {
    localStorage.setItem('theme-preference', 'dark')
    localStorage.setItem('agaric:look', 'spore')
  })
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(/\/assets\/index-.*\.js$/, async (route) => {
    await held
    await route.continue()
  })
  const ground = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor)
  await page.goto('/', { waitUntil: 'commit' })
  await page.locator('#root').waitFor({ state: 'attached' })
  await expect.poll(ground).not.toBe('rgba(0, 0, 0, 0)')
  const before = await ground()
  release()
  await expect(page.locator('[data-slot="sidebar"]')).toBeVisible()
  expect(before).toBe(await ground())
})
