import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { finishSyncSession } from './domain'
import {
  childIds,
  clearConsoleErrors,
  emitMockEvent,
  expect,
  expectRaised,
  expectViewLoaded,
  failNext,
  ipc,
  keepSyncChannels,
  navigateToView,
  openPage,
  pairOnePeer,
  pauseBetweenSyncs,
  syncButton,
  syncChannelCount,
  syncTooltipLines,
  test,
  waitForBoot,
} from './helpers'

/**
 * The buttons on toasts that report what happened out of sight: a sync
 * that failed, sync changes the boot set aside, text a sync kept in the Trash and pages a
 * sync renamed. Each is clicked by its name, and what it does is read back from the app.
 * A page that failed to load says so in its own place, with the same *Retry*.
 */

function toast(page: Page, text: string) {
  return page.locator('[data-sonner-toast]').filter({ hasText: text })
}

interface MockErrorWindow {
  __injectMockError: (command: string, message: string) => void
  __clearMockErrors: () => void
}

test('Retry sync on a failed sync starts a session again, which ends synced @sync', async ({
  page,
}) => {
  // Paused, so no scheduled sync starts a session the Retry did not; sonner renders
  // on a timer of its own, so the clock is run after each step that raises a toast.
  await page.clock.install()
  await waitForBoot(page)
  await pairOnePeer(page)
  await pauseBetweenSyncs(page)
  await keepSyncChannels(page)
  await failNext(page, 'start_sync', 'Connection refused')
  const button = syncButton(page)

  await button.click()
  const failed = toast(page, 'Sync with Paired Device failed')
  await expectRaised(page, failed)
  await expect(button).toHaveAttribute('aria-disabled', 'false')
  const channels = await syncChannelCount(page)

  await failed.getByRole('button', { name: 'Retry sync', exact: true }).click()
  await expect.poll(() => syncChannelCount(page)).toBe(channels + 1)
  await finishSyncSession(page)
  await page.clock.runFor(100)
  await expect(await syncTooltipLines(page)).toHaveText([
    'Sync all devices',
    'Last synced just now',
  ])
})

test('Review on the boot’s set-aside sync changes opens Settings › Sync & devices @sync @settings @boot', async ({
  page,
}) => {
  // The boot reports what it set aside before any listener exists, so the answer is
  // wrapped before the mock installs `invoke`.
  await page.addInitScript(() => {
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
            wrapped = async (cmd, args, opts) => {
              const answer = await fn(cmd, args, opts)
              return cmd === 'get_recovery_status'
                ? { ...(answer as object), sync_quarantined_this_boot: 2 }
                : answer
            }
          },
        })
      },
    })
  })
  await waitForBoot(page)

  const notice = toast(page, '2 changes from another device could not be applied')
  await notice.getByRole('button', { name: 'Review', exact: true }).click()
  await expectViewLoaded(page, 'Settings')
  await expect(page.getByRole('tab', { name: 'Sync & devices' })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await expect(page.getByTestId('settings-panel-sync')).toBeVisible()
  await expect(notice).toHaveCount(0)
})

test('Open Trash on text a sync kept opens the Trash, and the next report starts afresh @sync @pages', async ({
  page,
}) => {
  await waitForBoot(page)
  const report = (titles: string[]) =>
    emitMockEvent(page, 'sync:local_text_kept', { type: 'local_text_kept', page_titles: titles })

  await report(['Projects'])
  await report(['Meetings'])
  const kept = toast(page, 'Another device deleted or moved')
  await expect(kept).toHaveText(/Another device deleted or moved 2 pages\./)

  await kept.getByRole('button', { name: 'Open Trash', exact: true }).click()
  await expectViewLoaded(page, 'Trash')
  await expect(kept).toHaveCount(0)

  // The pages the closed toast counted are not counted again.
  await report(['Quick Notes'])
  await expect(kept).toHaveText(/Another device deleted or moved “Quick Notes”\./)
})

test('Open History on pages a sync renamed opens History @sync @pages', async ({ page }) => {
  await waitForBoot(page)
  await emitMockEvent(page, 'pages:renamed', [
    { page_id: SEED_IDS.PAGE_PROJECTS, from: 'Projects', to: 'Projects (2)' },
  ])
  const notice = toast(page, 'Renamed “Projects” to “Projects (2)”')

  await notice.getByRole('button', { name: 'Open History', exact: true }).click()
  await expectViewLoaded(page, 'History')
  await expect(notice).toHaveCount(0)
})

test('a press that a toast slides in under still reaches the control pressed @editor', async ({
  page,
}) => {
  await waitForBoot(page)
  // Where toasts come up, a button of the page.
  await page.evaluate(() => {
    const button = document.createElement('button')
    button.textContent = 'Under the toast'
    button.style.cssText = 'position:fixed;right:0;bottom:0;width:380px;height:160px'
    button.addEventListener('click', () => (button.textContent = 'Pressed'))
    document.querySelector('main')?.append(button)
  })
  const button = page.getByRole('button', { name: 'Under the toast' })
  const at = await button.boundingBox()
  if (!at) throw new Error('the button has no box')
  await page.mouse.move(at.x + at.width / 2, at.y + at.height - 50)
  await page.mouse.down()
  await emitMockEvent(page, 'pages:renamed', [
    { page_id: SEED_IDS.PAGE_PROJECTS, from: 'Projects', to: 'Projects (2)' },
  ])
  const notice = toast(page, 'Renamed “Projects” to “Projects (2)”')
  await expect
    .poll(async () => {
      const box = await notice.boundingBox()
      return (
        box !== null && box.y < at.y + at.height - 50 && box.y + box.height > at.y + at.height - 50
      )
    })
    .toBe(true)

  await page.mouse.up()
  await expect(page.getByRole('button', { name: 'Pressed' })).toBeVisible()
  await notice.getByRole('button', { name: 'Open History', exact: true }).click()
  await expectViewLoaded(page, 'History')
})

/** The page's blocks cannot be read until the returned function is called. */
async function failPageLoads(page: Page): Promise<() => Promise<void>> {
  await page.evaluate(() => {
    ;(window as unknown as MockErrorWindow).__injectMockError(
      'load_page_subtree',
      'database is locked',
    )
  })
  return () => page.evaluate(() => (window as unknown as MockErrorWindow).__clearMockErrors())
}

for (const mode of ['blocks', 'one text', 'a canvas'] as const) {
  test(`a page shown as ${mode} that failed to load says so in its place, and Retry loads it @pages @editor`, async ({
    page,
  }) => {
    const pageId = SEED_IDS.PAGE_QUICK_NOTES
    const text = 'Jot down quick thoughts and ideas here.'
    await waitForBoot(page)
    if (mode === 'one text') {
      await page.evaluate(() => localStorage.setItem('agaric-edit-mode', 'page'))
    }
    if (mode === 'a canvas') {
      await ipc(page, 'set_property', {
        blockId: pageId,
        key: 'canvas',
        value: { value_text: 'true' },
      })
    }
    const before = await childIds(page, pageId)
    const readable = await failPageLoads(page)

    await openPage(page, 'Quick Notes')
    const main = page.locator('#main-content')
    const failed = main.getByRole('alert').filter({ hasText: 'Failed to load blocks' })
    await expect(failed).toBeVisible()
    await expect(main.getByText(text)).toHaveCount(0)
    // It is not taken for an empty page, which gets a first line and offers another.
    await expect(main.getByRole('button', { name: 'Add block', exact: true })).toHaveCount(0)
    await expect(main.locator('.ProseMirror')).toHaveCount(0)
    await expect(main.getByText('0 words')).toHaveCount(0)
    await expect(toast(page, 'Failed to load blocks')).toHaveCount(0)
    expect(await childIds(page, pageId)).toEqual(before)
    clearConsoleErrors(page)
    await readable()

    await failed.getByRole('button', { name: 'Retry', exact: true }).click()
    await expect(main.getByText(text)).toBeVisible()
    await expect(failed).toHaveCount(0)

    await navigateToView(page, 'Journal')
    await openPage(page, 'Quick Notes')
    await expect(main.getByText(text)).toBeVisible()
    expect(await childIds(page, pageId)).toEqual(before)
  })
}

for (const mode of ['blocks', 'one text'] as const) {
  test(`a reload that fails leaves a new page being written as ${mode} open @pages @editor`, async ({
    page,
  }) => {
    await waitForBoot(page)
    if (mode === 'one text') {
      await page.evaluate(() => localStorage.setItem('agaric-edit-mode', 'page'))
    }
    await page.keyboard.press('Control+n')
    await expect(page.getByRole('textbox', { name: 'New page title' })).toBeFocused()
    await page.keyboard.type('Trip')
    await page.keyboard.press('Enter')
    const editor = page.locator('#main-content .ProseMirror')
    await expect(editor).toBeFocused()
    await page.keyboard.type('Pack')

    const readable = await failPageLoads(page)
    await emitMockEvent(page, 'sync:complete', {
      type: 'complete',
      ops_received: 1,
      ops_sent: 0,
      changed_blocks: 1,
    })
    await expect(toast(page, 'Failed to load blocks')).toBeVisible()
    await page.keyboard.type(' the bag')
    await expect(editor).toHaveText('Pack the bag')
    clearConsoleErrors(page)
    await readable()
  })
}

test('a day of the week that failed to load says so in its place, and Retry loads it @journal', async ({
  page,
}) => {
  await waitForBoot(page)
  const readable = await failPageLoads(page)
  await page.getByRole('tab', { name: 'Weekly view', exact: true }).click()
  const main = page.locator('#main-content')
  const failed = main.getByRole('alert').filter({ hasText: 'Failed to load blocks' })
  await expect(failed).toHaveCount(1)
  await expect(main.getByTestId('sortable-block')).toHaveCount(0)
  const adding = main.getByRole('button', { name: 'Add block', exact: true })
  const without = await adding.count()
  clearConsoleErrors(page)
  await readable()

  await failed.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(failed).toHaveCount(0)
  await expect(main.getByText('Buy groceries')).toBeVisible()
  await expect(adding).toHaveCount(without + 1)
})
