import type { Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { expect, test } from './helpers'

const TITLE = 'Outline long page'

/**
 * Rows past a tree's initial render window are placeholders of
 * estimated height until they scroll into view. An outline click that
 * smooth-scrolled to the center of an unvisited heading hydrated every row on
 * the way, each grew past its estimate, and the heading ended screens below.
 */
async function openLongPage(page: Page) {
  await page.goto('/')
  await page.locator('[data-testid="block-static"]').first().waitFor()
  await page.evaluate(
    async ({ title, spaceId }) => {
      const internals = (window as unknown as Record<string, unknown>)['__TAURI_INTERNALS__'] as {
        invoke: (cmd: string, args: unknown) => Promise<unknown>
      }
      const parentId = await internals.invoke('create_page_in_space', {
        parentId: null,
        content: title,
        spaceId,
      })
      await internals.invoke('create_blocks_batch', {
        specs: Array.from({ length: 500 }, (_, i) => ({
          blockType: 'content',
          // Wrapped paragraphs, so a row's real height is well past the estimate.
          content:
            i === 1
              ? '[jump](#heading-450)'
              : i % 25 === 0
                ? `# Heading ${i}`
                : `row ${i} ${'lorem ipsum '.repeat(20)}`,
          parentId,
          position: null,
        })),
      })
    },
    { title: TITLE, spaceId: SEED_IDS.SPACE_PERSONAL },
  )

  await page.keyboard.press('Control+k')
  await page.locator('[cmdk-input]').first().fill(TITLE)
  await page.locator('[cmdk-item]').filter({ hasText: TITLE }).first().click()
  await expect(page.locator('[aria-label="Page title"]')).toHaveText(TITLE)
  // The new page's tree has rendered. Not `nth(10)`: only the rows that fit
  // the viewport hydrate, and at the reading width a wrapped row is
  // three lines, so nine rows fill 720px.
  await page.locator('[data-testid="block-static"]').filter({ hasText: 'Heading 0' }).waitFor()
}

const farHeading = (page: Page) =>
  page.locator('[data-testid="block-static"]').filter({ hasText: 'Heading 450' })

test('the outline brings a heading far down a long page into view @pages', async ({ page }) => {
  await openLongPage(page)
  await page.getByRole('button', { name: 'Page actions', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Open outline', exact: true }).click()
  await page.getByRole('button', { name: 'Heading 450', exact: true }).click()

  await expect(farHeading(page)).toBeInViewport()
})

test('a link to a heading far down a long page brings it into view @pages @editor', async ({
  page,
}) => {
  await openLongPage(page)
  await page.getByText('jump', { exact: true }).click()

  await expect(farHeading(page)).toBeInViewport()
})
