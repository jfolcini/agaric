/**
 * A long page is about as long before it has been scrolled through as after (#8058): a row that
 * was never drawn takes the room its text is likely to need (`estimatedLines`), so the first
 * End arrives on the last block.
 */

import { expect, test, waitForBoot } from './helpers'
import { openPageByTitle, seedPage } from './page-mode'

const TITLE = 'A long page'
const LAST = 'the last line of all'
const WORDS = 'the quick note about the garden wall and what it still needs before winter comes '

/** As mixed as notes are: lines of 15 to 400 characters, headings, code and tables. */
function text(i: number): string {
  if (i % 25 === 4) return `## Section ${i}`
  if (i % 40 === 9) return '```js\nconst a = 1\nconst b = 2\nconst c = 3\n```'
  if (i % 40 === 19) return '| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |'
  return `${i} ${WORDS.repeat(5)}`.slice(0, [70, 30, 160, 400, 80, 240, 15, 100][i % 8])
}

for (const { name, width } of [
  { name: 'a wide window', width: 1280 },
  { name: 'a window whose sidebar leaves the page little room', width: 768 },
]) {
  test(`End reaches the last block of a long page the first time, in ${name} @editor @pages`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 })
    await waitForBoot(page)
    const rows = [...Array.from({ length: 79 }, (_, i) => text(i)), LAST]
    const { ids } = await seedPage(
      page,
      TITLE,
      rows.map((row) => [0, row] as const),
    )
    await openPageByTitle(page, TITLE)
    await expect(page.getByTestId('block-static').first()).toBeVisible()
    await expect(page.locator(`li[data-block-id="${ids.at(-1)}"]`)).toHaveAttribute(
      'data-placeholder',
      '',
    )

    await page.locator('#main-content').focus()
    await page.keyboard.press('End')
    const last = page.getByTestId('block-static').filter({ hasText: LAST })
    await expect(last).toBeInViewport({ ratio: 1 })
    // Still there once the rows round it are drawn and have their own heights.
    await expect(page.locator('li[data-placeholder]:near(li:last-child, 100)')).toHaveCount(0)
    await expect(last).toBeInViewport({ ratio: 1 })
  })
}
