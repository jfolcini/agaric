// @real-backend
/**
 * The arrow keys go from one written day into the next (#8048), in the week's
 * list and in Stream, also into a day whose notes were not drawn yet.
 */

import type { Locator, Page } from '@playwright/test'

import { SEED_IDS } from '../src/lib/tauri-mock/seed'
import { expect, ipc, navigateToView, seedSearchBlocks, test, waitForBoot } from './helpers'

/** Two days of last week with an empty one between, and enough lines that the second starts off screen. */
const lastWeek = (day: number): string => {
  const d = new Date()
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7) - 7 + day)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const [TUESDAY, THURSDAY] = [lastWeek(1), lastWeek(3)] as const
const LINES = Array.from({ length: 30 }, (_, i) => `Line ${i + 1}`)

async function write(page: Page, date: string, lines: string[]): Promise<string[]> {
  const pageId = await ipc<string>(page, 'create_page_in_space', {
    parentId: null,
    content: date,
    spaceId: SEED_IDS.SPACE_PERSONAL,
  })
  return seedSearchBlocks(
    page,
    lines.map((content) => ({ content, parentId: pageId })),
  )
}
const day = (page: Page, iso: string): Locator => page.locator(`#journal-${iso}`)

/** Types at the caret and says which block of `date` got it. */
async function typeIn(page: Page, date: string, text: string): Promise<void> {
  await expect(day(page, date).locator('[contenteditable="true"]')).toBeFocused()
  await page.keyboard.type(text)
}

test.use({ viewport: { width: 1200, height: 800 } })

for (const [name, tab, first, last] of [
  ['the week’s list', 'Weekly view', TUESDAY, THURSDAY],
  // Stream runs back from today.
  ['Stream', 'Stream view', THURSDAY, TUESDAY],
] as const) {
  test(`the arrow keys go from a day into the next written one and back, in ${name} @journal @editor`, async ({
    page,
  }) => {
    await waitForBoot(page)
    const top = await write(page, first, LINES)
    const [below] = (await write(page, last, ['Below', 'Lowest'])) as [string]
    await navigateToView(page, 'Journal')
    await page.getByRole('tab', { name: tab }).click()
    if (tab === 'Weekly view') await page.getByRole('button', { name: 'Previous week' }).click()
    await day(page, first).evaluate((el) => el.scrollIntoView())
    await expect(day(page, first).getByText('Line 1', { exact: true })).toBeVisible()

    const end = day(page, first).locator(`[data-block-id="${top.at(-1)}"]`)
    await end.scrollIntoViewIfNeeded()
    await end.getByTestId('block-static').click()
    await page.keyboard.press('End')
    await page.keyboard.press('ArrowDown')
    await typeIn(page, last, 'a')
    await page.keyboard.press('ArrowUp')
    await typeIn(page, first, 'b')
    await page.keyboard.press('Escape')

    const content = (id: string) =>
      ipc<{ content: string }>(page, 'get_block', { blockId: id }).then((b) => b.content)
    await expect.poll(() => content(top.at(-1) as string)).toMatch(/b/)
    expect(await content(below)).toMatch(/a/)
    expect((await content(below)).replace('a', '')).toBe('Below')
    expect((await content(top.at(-1) as string)).replace('b', '')).toBe('Line 30')
  })
}
