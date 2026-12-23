/**
 * E2E — the first overlay a shortcut opens after a start takes the keys that follow at once,
 * with no wait for its field, as a person types them. Holding back the overlay's file shows
 * the loss: an overlay loaded apart from the app has no field until its file has run.
 */

import type { Page } from '@playwright/test'

import { emitMockEvent, expect, test, waitForBoot } from './helpers'

const OVERLAYS = [
  {
    name: 'New page',
    file: 'NewPageDialog',
    open: (page: Page) => page.keyboard.press('Control+n'),
    field: 'New page title',
  },
  {
    name: 'the shortcut list',
    file: 'KeyboardShortcuts',
    open: async (page: Page) => {
      // Off the editor, where `?` is a character.
      await page.locator('header').first().click()
      await page.keyboard.press('?')
    },
    field: 'Filter shortcuts',
  },
  {
    name: 'Quick capture',
    file: 'QuickCaptureDialog',
    // What the OS hotkey opens; a capture link needs none.
    open: (page: Page) => emitMockEvent(page, 'deeplink:capture', { kind: 'prefill', text: '' }),
    field: 'Quick capture content',
  },
  {
    name: 'find in page',
    file: 'InPageFind',
    open: (page: Page) => page.keyboard.press('Control+f'),
    field: 'Find in page',
  },
] as const

for (const { name, file, open, field } of OVERLAYS) {
  test(`typing as ${name} opens keeps every letter @pages @search @settings @journal`, async ({
    page,
  }) => {
    await page.route(`**/assets/${file}-*.js`, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1500))
      await route.continue()
    })
    await waitForBoot(page)
    await open(page)
    await page.keyboard.type('Weekly review', { delay: 40 })
    await expect(page.getByRole('textbox', { name: field, exact: true })).toHaveValue(
      'Weekly review',
    )
  })
}
