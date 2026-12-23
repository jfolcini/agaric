/**
 * A view's header (a journal day's Blocks | Page switch, bookmark and kebab) stays on a mouse window of any width: below `md` it stays pinned
 * above the scroller instead of scrolling away as on a touch phone, and it
 * survives the window crossing `md`. On a touch device crossing `md` swaps
 * the header between its two slots, and the header survives that too.
 * An open page's header scrolls away at any width: `page-title-scrolls.spec.ts`.
 */

import { devices, type Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { expect, ipc, navigateToView, openPage, test, waitForBoot } from './helpers'

/** Makes today long enough to scroll at 800 px. */
async function addLines(page: Page): Promise<void> {
  await ipc(page, 'create_blocks_batch', {
    specs: Array.from({ length: 60 }, (_, i) => ({
      blockType: 'content',
      content: `block ${i}`,
      parentId: SEED_IDS.PAGE_DAILY,
      position: null,
    })),
  })
}

function modeSwitch(page: Page) {
  return page.getByRole('radiogroup', { name: 'Editing mode' })
}

test.describe('view header on a mouse window @journal', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await waitForBoot(page)
  })

  test('stays on screen while a narrow window scrolls', async ({ page }) => {
    await addLines(page)
    await openPage(page, 'Quick Notes')
    await navigateToView(page, 'Journal')
    await page.setViewportSize({ width: 700, height: 800 })
    await expect(page.getByText('block 0', { exact: true })).toBeVisible()
    await page.mouse.move(350, 500)
    await page.mouse.wheel(0, 3000)
    await expect(page.getByText('block 0', { exact: true })).not.toBeInViewport()
    await expect(modeSwitch(page)).toBeInViewport()
    await expect(page.getByRole('button', { name: 'Page actions' })).toBeInViewport()
  })

  test('survives the window narrowing and widening across md', async ({ page }) => {
    for (const width of [700, 1280, 700, 1280]) {
      await page.setViewportSize({ width, height: 800 })
      await expect(modeSwitch(page)).toBeVisible()
    }
  })
})

const iPhone = devices['iPhone 13']

test.describe('view header on a touch device @pages @mobile', () => {
  test.use({
    viewport: { width: 1000, height: 800 },
    hasTouch: iPhone.hasTouch,
    isMobile: iPhone.isMobile,
    userAgent: iPhone.userAgent,
  })

  test('survives the screen widening across md', async ({ page }) => {
    await waitForBoot(page)
    await navigateToView(page, 'Pages')
    const header = page.getByTestId('view-header-outlet')
    for (const width of [1000, 700, 1000]) {
      await page.setViewportSize({ width, height: 800 })
      await expect(header.getByPlaceholder('Search pages...')).toBeVisible()
    }
  })
})
